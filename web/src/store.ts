import type { ConnectionState } from "./generated/ConnectionState.ts";
import type { SessionInfo } from "./generated/SessionInfo.ts";
import type { UiEvent } from "./generated/UiEvent.ts";
import type { CacheInfo, CacheOp, Hub } from "./hub.ts";
import { isNarrow } from "./platform.ts";
import { SERVER_DEVICE, SERVER_GROUP, sortKey, waitHint, waitsFor } from "./sidebar.ts";
import { mergeWorkspaces, projectsOn } from "./workspaces.ts";
import { ownChatId, ownChatOf, ownChatsOf, ownChatTitle } from "./agentPage.ts";
import { pendingText, whoText } from "./groupChat.ts";
import { parseUsage, type UsageStats } from "./usage.ts";
import { applyHostLoad, emptyHostLoad, isUnsupported, type HostLoadState } from "./hostload.ts";
import { afterTurn, confirmInserted, joinQueued, joinQueuedImages, settleCancel, settleInsert, type Queued } from "./queue.ts";
import { clearImages, dropLegacyImages, ImageFetcher, registerFetcher } from "./imageCache.ts";
import { isImagesUnsupported } from "./logImages.ts";
import { fitImages, imageBudget, type PastedImage } from "./images.ts";
import { DropMounts, type DropRef } from "./paths.ts";
import { choiceAck, controlNotice, inputNotice, replyAck, resumeChoice, startModel, userAck, type AckResult } from "./uplink.ts";
import { saved, savedModels, stampContextWindows, stampTaskTimes, withoutPending, withPending } from "./storage.ts";
import { addText, type Collab } from "./agents.ts";
import { asPanes, History, NEW_DRAFT, type PaneId } from "./nav.ts";
import { defaultCollab } from "./collab.ts";
import { BotStore } from "./botStore.ts";
import { AgentsStore } from "./agentsStore.ts";
import { isBotKey } from "./bots.ts";
import type { DeviceInfo } from "./generated/DeviceInfo.ts";
import {
  type MessageImage,
  addSending,
  allowLine,
  answerLine,
  apply,
  cancelInsertLine,
  denyLine,
  serverErrorText,
  failSending,
  failUnread,
  failUser,
  markDelivered,
  cachedLimits,
  limitRank,
  mergeRateLimits,
  initializeLine,
  interruptLine,
  isResumeCommand,
  markInterrupting,
  newThread,
  onProcessExit,
  parseCancelled,
  parseCommands,
  applyPending,
  defaultEffortFor,
  defaultModelFor,
  parseModels,
  parseRateLimits,
  runningTasks,
  removeItem,
  setEffortLine,
  setModelLine,
  stopTaskLine,
  userLine,
  userState,
  withResume,
  type Ask,
  type PendingChoice,
  type SlashCommand,
  type Thread,
} from "./model.ts";

export interface Session {
  id: string;
  parent?: string;
  forkedAt?: number;
  title: string;
  cwd?: string;
  running: boolean;
  updated: number;
  /** 最后一次用户发言时间（Unix 秒），侧边栏排序用；服务器没报时为 null，退回 `updated`。 */
  active: number | null;
  /** 服务器报的日志最后更新时间（Unix 秒），重放时不会变，用来判断额度事件的新旧。 */
  logUpdated: number;
  /** 最近一次订阅时 hubd 报的日志长度：偏移更小的事件是重放的历史。旧版 hubd 不报。 */
  live?: number;
  /**
   * 同步中：订阅回了 `attached`、还没追上（`synced`）。显示的是本机缓存或回放到一半的历史，
   * 里面的审批卡片可能早就在别处回答过了，追上之前不能回。旧版 hubd 不发 `attached`，不会进来。
   */
  syncing: boolean;
  /** 这次订阅里服务器报过“没在运行”。它可能比日志回放先到，追上时再按进程没了收尾一次。 */
  exited?: boolean;
  deviceOnline: boolean;
  attached: boolean;
  thread: Thread;
  /** 这个项目的 `/` 命令。不同项目的技能不同。 */
  commands?: SlashCommand[];
  /** 已关闭：不在侧边栏显示，用 `/resume` 找回。 */
  archived: boolean;
  /** 一轮进行中发的消息，见 `queue.ts`。 */
  queue: Queued[];
}

/** 新会话发出后刷新列表的时间点：haiku 起标题一般 4～6 秒。 */
const TITLE_REFRESH_MS = [7000, 20000];
/** 对话里派活、讨论那几块读过的后台输出最多留几份（`execOutputs`）。 */
const EXEC_OUTPUTS_MAX = 16;

export interface BrowseState {
  device: string | null;
  path: string | null;
  parent: string | null;
  entries: string[];
  error: string | null;
  loading: boolean;
}

/** 「协同」草稿的键：新会话页（`NEW_DRAFT`）、还没开始的侧边对话（`side:<主对话>`）。会话 ID 不会是这样。 */
const isDraftKey = (key: string): boolean => key === NEW_DRAFT || key.startsWith("side:");

/** 旧 hubd 不认 `Start` 的 `fork`，会把侧边对话写进主对话的记录（见 `features`）。 */
const FORK_UNSUPPORTED = "服务器上的 hubd 版本较旧，不支持侧边对话（会写进主对话的记录），升级 hubd 后再用";

export class Store {
  connection: ConnectionState | null = null;
  /** hubd 在会话列表里说它支持的、旧版会悄悄忽略的功能（`Sessions.features`）；旧版不说，是空的。 */
  features: string[] = [];
  sessions = new Map<string, Session>();
  private children = new Map<string, Set<Session>>();
  /**
   * 旁边那一栏选中的对话：侧边对话按主对话的 ID 记，智能体的专属对话按 `<设备>/<种类>` 记；null 是点了“新开一个”、还没发第一句。
   * 没有的按 `sideSession`、`ownChat` 的默认。
   */
  private picks = new Map<string, string | null>();
  selected: string | null = null;
  memAvailableMb: number | null = null;
  error: string | null = null;
  url = saved.url.get();
  showSettings = this.url === "";
  models = savedModels();
  commands = saved.commands.get();
  /** 用户选的默认模型和强度（可能已不在模型列表里，用 `defaultModel` / `defaultEffort` 取有效值）。 */
  defaults = saved.defaults.get();
  private pending = saved.pending.get();
  limits = cachedLimits(saved.limits.get());
  /** 右侧窗格，每个会话各记各的（12-22 用户定：一个会话开了，别的不跟着弹），记在本地；窄屏打开时不恢复。 */
  private panes = isNarrow() ? {} : asPanes(saved.panes.get());
  /** 窗格是刚点开的，播一次滑入；切会话带出来的不播。 */
  paneFresh = false;
  /** 详细档：工具调用逐条展开显示，不合并（Ctrl+O 切换）。 */
  verbose = saved.verbose.get();
  /** 窄屏下会话列表是否展开，手机上打开 App 先看列表。 */
  showDrawer = isNarrow();
  /** 图标栏当前视图（会话栏和主区域的内容）。 */
  view = saved.view.get();
  /** 会话栏手动收起（记在本地）。 */
  sideCollapsed = saved.sideCollapsed.get();
  /** 消息区太窄、会话栏改成浮层时，浮层是否展开。 */
  sideFloatOpen = false;
  private history = new History();
  /** 等确认结束的会话。 */
  stopping: Session | null = null;
  /** 正在重命名的会话（弹窗开着）。 */
  renaming: Session | null = null;
  /** 确认结束后是关闭会话还是只结束进程。 */
  archiveAfterStop = false;
  /** `/resume` 弹窗。 */
  showResume = false;
  taskOutput: { path: string; text: string | null; error: string | null } | null = null;
  /**
   * 对话里派活、讨论那一块（`CollabStep.tsx`）展开时读的后台输出，按路径存，和窗格的 `taskOutput` 分开（两边可能同时开着）。
   * 回来的内容整份换掉（界面按引用判断变没变）；最多留 `EXEC_OUTPUTS_MAX` 份，先读的先丢。
   */
  execOutputs = new Map<string, { text: string | null; error: string | null }>();
  /** 整体用量（使用情况窗格），打开窗格或点刷新时向服务器要一次。 */
  usage: { stats: UsageStats | null; error: string | null; loading: boolean } = { stats: null, error: null, loading: false };
  /** 新会话页、还没开始的侧边对话里「协同」选的限制（还没有会话 ID），开会话时存到服务器，见 `collab.ts`。 */
  private collabDrafts = new Map<string, Collab>();
  /** 服务器负载（会话栏底部和「服务器」窗格）：随会话列表刷新，窗格开着时每 5 秒要一次。 */
  hostLoad: HostLoadState = emptyHostLoad();
  /** 设置里的「本机缓存」面板：位置和占用、正在做的操作、上一次的错误。 */
  cache: { open: boolean; info: CacheInfo | null; busy: CacheOp | null; error: string | null } = { open: false, info: null, busy: null, error: null };
  /** 新会话要用的工作区，服务器上的路径。 */
  cwd = saved.cwd.get();
  private workspaces = saved.workspaces.get();
  showWorkspace = false;
  browse: BrowseState = { device: null, path: null, parent: null, entries: [], error: null, loading: false };
  mounting = false;
  mountError: string | null = null;
  /** 登记的设备和在线状态（hubd 查 Tailscale），没拿到时为 null。 */
  devices: DeviceInfo[] | null = null;
  devicesError: string | null = null;
  devicesLoading = false;
  /** 草稿被界面以外的逻辑改写（排队消息放回输入框）时加一，输入框据此重读。 */
  draftRev = 0;
  version = 0;
  /** 协议版本不一致时连接层已停止收发，界面整个主区域换成阻断页，握手成功后清掉。 */
  versionProblem: { server: number | null; client: number } | null = null;

  private listeners = new Set<() => void>();
  private frame = 0;
  private browsesInFlight = 0;
  /** 等 `initialize` 回复的请求，只认当次的，重放旧日志不算。 */
  private initRequests = new Map<string, Session>();
  /** 撤回插入消息的请求：request_id → 会话、消息 uuid、撤回后是否放回输入框。 */
  private cancelRequests = new Map<string, { session: Session; id: string; edit: boolean }>();
  /** 等 hubd 回执的 input：id → 回执到了怎么办。回执只处理一次。 */
  private acks = new Map<string, (error: AckResult | null) => void>();
  private initialized = new Set<string>();
  private drafts = saved.drafts.get();
  private attached: Record<string, DropRef[]> = {};
  /** 粘贴进输入框、还没发出的截图，按草稿分开；只在内存里（几 MB 的图不进 localStorage）。 */
  private pasted: Record<string, PastedImage[]> = {};
  /** 每个会话发消息的先后（`sendInOrder`）：带图的消息要先压缩（异步），后发的不能抢到前面。 */
  private sendChains = new Map<string, Promise<void>>();
  private dropMounts = new DropMounts();
  private taskTimes = saved.taskTimes.get();
  private contextWindows = saved.contextWindows.get();
  private limitsSave: ReturnType<typeof setTimeout> | 0 = 0;

  private hub: Hub;
  /** 按需取被 hubd 省掉的图片（Claude 读过的图、粘贴的截图）。 */
  readonly imageFetcher: ImageFetcher;
  /** bot 对话（键 `@<bot>`），见 `botStore.ts`。 */
  readonly bots: BotStore;
  /** 设备 / 智能体的配置页，见 `agentsStore.ts`。 */
  readonly agents: AgentsStore;

  constructor(hub: Hub) {
    this.hub = hub;
    this.agents = new AgentsStore({
      send: (op, body) => hub.send({ type: "agents", op, body }),
      connected: () => this.connection === "connected",
      changed: () => this.changed(),
    });
    this.imageFetcher = new ImageFetcher((msg) => hub.send(msg));
    registerFetcher(this.imageFetcher);
    dropLegacyImages();
    this.bots = new BotStore({
      input: (key, line, onAck, id) => this.input({ id: key }, line, onAck, id),
      attach: (key) => void this.send({ type: "attach", session: key, after: 0 }),
      changed: () => this.changed(),
    });
    void hub.onEvent((events) => {
      // 整批都是不影响界面的事件（如内容没变的任务输出轮询）时不刷新。
      let dirty = false;
      for (const event of events) if (this.onEvent(event) !== false) dirty = true;
      if (dirty) this.changed();
    });
    if (this.url) void this.connect(this.url);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = () => this.version;

  /** 一帧最多刷新一次界面。隐藏时 rAF 不触发，模型照常更新，显示时补一次。 */
  private changed(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.version++;
      for (const listener of this.listeners) listener();
    });
  }

  async connect(url: string): Promise<void> {
    this.url = url;
    saved.url.set(url);
    // 窗口重建时连接还在，要主动问一次状态。
    const state = await this.hub.connect(url);
    // 连接建好了才能订阅：bot 先按上次的列表订阅，连不上时也能从本机缓存看。
    // 要在 setConnection 之前：它会要列表，列表可能马上就到。
    this.bots.restore(url);
    this.setConnection(state);
    this.changed();
  }

  openSettings(): void {
    this.showSettings = true;
    this.changed();
  }

  toggleSettings(): void {
    this.showSettings = !this.showSettings;
    this.changed();
  }

  private setConnection(state: ConnectionState): void {
    this.connection = state;
    if (state === "connected") {
      this.versionProblem = null;
      this.showSettings = false;
      // 重连的可能是升级过的 hubd：之前不支持负载统计、取图片的，再试一次；断线前没等到回复的图补发。
      this.hostLoad = { ...this.hostLoad, unsupported: false };
      this.imageFetcher.reconnected();
      this.agents.connected();
      this.refresh();
      this.requestDevices();
    } else {
      this.imageFetcher.disconnected();
      this.agents.disconnected();
    }
  }

  /** 会话列表和服务器负载（会话栏底部那一行）一起刷新：连上、回到窗口时各一次，平时不轮询。 */
  refresh(): void {
    void this.send({ type: "list" });
    this.requestHostLoad();
  }

  private send(msg: Parameters<Hub["send"]>[0]): Promise<void> {
    return this.hub.send(msg).catch((error) => {
      this.error = String(error);
      this.changed();
    });
  }

  /**
   * 所有 input 都从这里发：带 id，hubd 按 id 回执（`ack` 事件）。`onAck` 收到回执结果，
   * `null` 是已写给进程；连接层发送失败时收到 `send`，错误已记进 `this.error`。
   */
  private input(target: { id: string }, line: string, onAck?: (error: AckResult | null) => void, id: string = crypto.randomUUID()): void {
    if (onAck) this.acks.set(id, onAck);
    this.hub.send({ type: "input", session: target.id, id, line }).catch((error) => {
      this.acks.delete(id);
      this.error = String(error);
      onAck?.("send");
      this.changed();
    });
  }

  /** 控制消息：失败就在顶部提示；连接层发送失败时 `input` 已经提示过。 */
  private control(session: Session, line: string, label: string): void {
    this.input(session, line, (error) => {
      const notice = controlNotice(label, error);
      if (notice) {
        this.error = notice;
        this.changed();
      }
    });
  }

  /** 一个还什么都没有的会话（不在 `sessions` 里）。智能体的专属对话说第一句之前，页面上也先用它。 */
  blankSession(id: string): Session {
    return { id, title: "", running: false, updated: 0, active: null, logUpdated: 0, archived: false, syncing: false, deviceOnline: true, attached: false, thread: newThread(), queue: [] };
  }

  private session(info: SessionInfo): Session {
    let session = this.sessions.get(info.id);
    if (!session) {
      session = { ...this.blankSession(info.id), title: info.title ?? "未命名会话", active: info.active };
      this.sessions.set(info.id, session);
    }
    if (info.parent && !session.parent) {
      session.parent = info.parent;
      // active 和 updated 都会随续聊变化。新分叉把首条消息的时间保存在 ID 里，换设备仍能还原。
      const stamp = /^side-(\d{13})-/.exec(info.id);
      session.forkedAt = stamp ? Number(stamp[1]) / 1000 : info.active ?? info.updated ?? 0;
      const siblings = this.children.get(info.parent) ?? new Set<Session>();
      siblings.add(session);
      this.children.set(info.parent, siblings);
    }
    return session;
  }

  /** 一个主对话的侧边对话，最近说过话的在前；关掉过的也在（窗格右上角的历史）。 */
  sides(parent: string): Session[] {
    return [...(this.children.get(parent) ?? [])].sort((a, b) => sortKey(b) - sortKey(a));
  }

  /** 侧边对话窗格里显示的那个：选过的；没选过就是最近说过话、没关掉的。点了“新开一个”、还没发第一句时没有。 */
  sideSession(parent: string): Session | undefined {
    const pick = this.picks.get(parent);
    if (pick === null) return undefined;
    const sides = this.sides(parent);
    return sides.find((s) => s.id === pick) ?? sides.find((s) => !s.archived);
  }

  /** 旁边那一栏换到以前的一个（关掉过的先恢复，才接得上）；null 是新开一个，发出第一句时才真的开。旧的都不关。 */
  private pick(owner: string, id: string | null): void {
    const chat = id ? this.sessions.get(id) : undefined;
    if (chat?.archived) {
      chat.archived = false;
      void this.send({ type: "archive", session: chat.id, archived: false });
    }
    this.picks.set(owner, id);
    this.changed();
  }

  pickSide(main: Session, id: string | null): void {
    this.pick(main.id, id);
  }

  /** 窗格里显示着这个侧边对话：订阅它，并认准它（别的设备上又开了新的，也不会自己换过去）；已经换成别的、点了新开的不动。 */
  viewSide(side: Session): void {
    if (this.sideSession(side.parent!) === side) this.picks.set(side.parent!, side.id);
    this.attach(side);
  }

  /** 侧栏的“等你”：Claude 的卡片、提醒，或这个对话里服务器上的智能体等你批准的请示（`sidebar.ts` 的 `waitsFor`）。 */
  waits(session: Session): boolean {
    return waitsFor(session.thread, this.agents.approvalsOf(session.id));
  }

  /** “等你”的会话多出的那行提示（`sidebar.ts` 的 `waitHint`）。 */
  waitHint(session: Session): string {
    return waitHint(session.thread, pendingText(this.agents.approvalsOf(session.id)));
  }

  /** 侧边对话：有主对话、且主对话还在列表里。主对话被保留期清理掉的，当普通会话显示。 */
  isSide(session: Session): boolean {
    return !!session.parent && this.sessions.has(session.parent);
  }

  /** 会话栏里的会话：不含侧边对话、智能体的专属对话。 */
  mainSessions(archived = false): Session[] {
    return [...this.sessions.values()].filter((s) => !this.isSide(s) && !ownChatOf(s.id) && s.archived === archived);
  }

  /** 一个智能体（`<设备>/<种类>`）的专属对话，最近说过话的在前；收起来的也在（它那一页右上角的历史）。 */
  ownChats(agent: string): Session[] {
    return ownChatsOf(this.sessions.values(), agent);
  }

  /** 它那一页右边显示的专属对话：选过的；没选过、选的那个收起来了，就是最近说过话的。点了“新开一个”、还没发第一句时没有。 */
  ownChat(agent: string): Session | undefined {
    const pick = this.picks.get(agent);
    if (pick === null) return undefined;
    const open = this.ownChats(agent).filter((s) => !s.archived);
    return open.find((s) => s.id === pick) ?? open[0];
  }

  pickOwnChat(agent: string, id: string | null): void {
    this.pick(agent, id);
  }

  /** 它那一页显示着这个专属对话：订阅它，并认准它（同 `viewSide`）。 */
  viewOwnChat(chat: Session): void {
    const agent = ownChatOf(chat.id)!;
    if (this.ownChat(agent) === chat) this.picks.set(agent, chat.id);
    this.attach(chat);
  }

  /** 有几个专属对话在等你（不是正看着的也算）：图标栏「设备」的角标。 */
  agentsWaiting(): number {
    return [...this.sessions.values()].filter((s) => !s.archived && ownChatOf(s.id) && this.waits(s)).length;
  }

  /** hubd 说它支持这个功能（见 `features`）。 */
  supports(feature: string): boolean {
    return this.features.includes(feature);
  }

  /** 返回 `false` 表示这条事件没有改变界面要显示的东西。 */
  private onEvent(event: UiEvent): boolean | void {
    // bot 对话（`@` 键）的事件交给 botStore；回执照旧在这里分派，出错照旧在顶部提示。
    if ("session" in event && isBotKey(event.session) && event.type !== "ack" && event.type !== "error") return this.bots.onEvent(event);
    switch (event.type) {
      case "connection":
        this.setConnection(event.state);
        break;
      case "version":
        this.versionProblem = { server: event.server, client: event.client };
        break;
      case "ack": {
        const onAck = this.acks.get(event.id);
        // 断线重连后补发的回执可能重复，没人等就忽略。
        if (!onAck) return false;
        this.acks.delete(event.id);
        onAck(event.error);
        break;
      }
      case "sessions":
        this.memAvailableMb = event.mem_available_mb;
        this.features = event.features ?? [];
        for (const info of event.sessions) {
          const session = this.session(info);
          session.title = info.title ?? session.title;
          session.cwd = info.cwd ?? session.cwd;
          session.updated = info.updated ?? session.updated;
          session.active = info.active ?? session.active;
          session.logUpdated = info.updated ?? session.logUpdated;
          session.archived = info.archived ?? false;
          session.running = info.running;
          if (info.running) this.flushPending(session);
          // 运行中的都订阅，这样才能知道哪个在等人决定。
          if (info.running || info.id === this.selected) this.attach(session);
        }
        this.rememberWorkspaces([...this.sessions.values()].filter((s) => !ownChatOf(s.id)));
        // 会话目录被清理掉的，记着的窗格也不留。
        for (const id of Object.keys(this.panes)) if (id !== NEW_DRAFT && !this.sessions.has(id)) this.setPane(id, null);
        {
          // 窗口一打开就更新模型列表，新会话页也要用。
          const running = event.sessions.find((info) => info.running);
          const session = running && this.sessions.get(running.id);
          if (session) this.requestInit(session);
        }
        this.bots.setList(event.bots);
        // 服务器不再有 bot（换了旧 hubd、去掉了配置）：回到会话。
        if (!this.bots.available && this.view === "bots") this.setView("home");
        break;
      case "event": {
        const session = this.sessions.get(event.session);
        if (session) {
          this.takeInit(event.payload);
          this.takeCancel(event.payload);
          this.takeLimits(session, event.seq, event.payload);
          const interrupting = session.thread.interruptAt != null, busy = session.thread.phase !== "idle";
          apply(session.thread, event.payload, this.models, event.seq);
          applyPending(session.thread, this.pending[session.id]);
          this.stampTasks(session, event.payload);
          this.stampContext(session, event.payload);
          // 不改 active：事件到达不能影响侧边栏顺序。
          session.updated = Math.floor(Date.now() / 1000);
          if (session.queue.length) this.settleQueue(session, interrupting);
          // 对话里改好了智能体的一项（`cc-agents` 的输出里有 said，在结果里是转义过的），或专属对话说完了一轮（可能刚移除、不加了）；
          // 回放的历史不算。
          const ended = busy && session.thread.phase === "idle" && !!ownChatOf(session.id);
          if (!session.syncing && (ended || event.payload.includes('\\"said\\"'))) this.agents.tuned();
        }
        break;
      }
      case "status": {
        const session = this.sessions.get(event.session);
        if (session) {
          session.running = event.running;
          session.exited = !event.running;
          if (event.running) this.flushPending(session);
          else {
            this.settleExit(session);
            this.restoreQueue(session);
          }
        }
        break;
      }
      case "device": {
        const session = this.sessions.get(event.session);
        if (session) session.deviceOnline = event.online;
        break;
      }
      case "attached": {
        // 先从本机缓存显示时会来两次：缓存末尾，hubd 回了再是日志长度。
        const session = this.sessions.get(event.session);
        if (session) {
          session.live = event.live;
          session.syncing = true;
          session.exited = false;
        }
        break;
      }
      case "synced": {
        const session = this.sessions.get(event.session);
        if (session) {
          session.syncing = false;
          // 没等到结局的后台任务、提醒、卡片到此为止，不然一直显示在跑、在等你。
          if (session.exited) this.settleExit(session);
        }
        break;
      }
      case "reset": {
        // 本机缓存接不上服务器上的日志（会话目录被清理后重建等）：清空，客户端已经从头重订，后面照常回放。
        const session = this.sessions.get(event.session);
        if (session) {
          session.thread = newThread();
          session.live = undefined;
          session.syncing = true;
        }
        break;
      }
      case "browse":
        this.browsesInFlight = Math.max(0, this.browsesInFlight - 1);
        // 连点时只显示最后一次的结果。
        if (!this.browsesInFlight) this.browse = { ...event, loading: false };
        break;
      case "mounted":
        // 为拖入文件挂的目录不是选工作区，不能切换工作区。
        if (this.takeFileMount(event.device, event.path, event.cwd, event.error)) break;
        this.mounting = false;
        if (event.cwd) this.chooseWorkspace(event.cwd);
        else this.mountError = event.error ?? "挂载失败";
        break;
      case "task_output": {
        // 内容没变就保留原对象，输出区按引用和文本判断，不用重画。没人在看的路径（窗格关了、块收起后被挤掉）不存。
        const same = (old: { text: string | null; error: string | null }) => old.text === event.text && old.error === event.error;
        const exec = this.execOutputs.get(event.path);
        const forExec = exec !== undefined && !same(exec);
        const forPane = this.taskOutput?.path === event.path && !same(this.taskOutput);
        if (forExec) this.execOutputs.set(event.path, { text: event.text, error: event.error });
        if (forPane) this.taskOutput = { path: event.path, text: event.text, error: event.error };
        if (!forExec && !forPane) return false;
        break;
      }
      case "usage": {
        const stats = event.stats ? parseUsage(event.stats) : null;
        const error = event.error ?? (stats ? null : "统计结果的格式不对，服务器上的统计命令可能和桌面端版本不匹配");
        // 失败时保留上一次的结果，界面同时提示错误。
        this.usage = { stats: stats ?? this.usage.stats, error, loading: false };
        break;
      }
      case "devices":
        this.devicesLoading = false;
        this.devicesError = event.error;
        // 失败时保留上一次的列表。
        if (!event.error) this.devices = event.devices;
        break;
      case "host_load":
        this.hostLoad = applyHostLoad(this.hostLoad, event.load, event.error);
        break;
      case "agents":
        this.agents.onEvent(event);
        if (this.agents.absent && this.view === "agents") this.setView("home");
        if (event.op === "list") this.closeRemoved();
        break;
      case "images":
        // 等着的缩略图自己刷新，不用重画整个界面。
        this.imageFetcher.receive(event.session, event.seq, event.images, event.error);
        return false;
      case "error":
        // 旧 hubd 不认识 `agents`：配置页自己提示，不弹错误。
        if (!event.session && this.agents.onUnsupported(event.message)) break;
        // 旧 hubd 不认识顺带发的 `host_load`：不弹错误，之后不再问，会话栏照旧显示可用内存。
        if (!event.session && isUnsupported(event.message)) {
          this.hostLoad = { ...this.hostLoad, unsupported: true };
          break;
        }
        // 旧 hubd 不认识 `images`：缩略图显示“服务端需要升级”，不弹错误。
        if (!event.session && isImagesUnsupported(event.message)) {
          this.imageFetcher.refuse();
          return false;
        }
        this.error = serverErrorText(event.message);
        if (event.session) {
          const session = this.sessions.get(event.session);
          if (session) {
            failSending(session.thread);
            // 启动可能失败了，问一次真实状态，下次发送才会重新启动进程。
            this.refresh();
          }
        }
        break;
    }
  }

  /**
   * 智能体移除了（登记表里没有它了，也没在添加）：它的专属对话跟着关掉。登记表读坏了、是空的不算；对话还开着的先不关
   * （移除它的就是这个对话，关早了活只做一半），下次读登记表时再关。
   */
  private closeRemoved(): void {
    const list = this.agents.list.data;
    if (!list?.agents.length || list.settings.broken) return;
    const keys = new Set([...list.agents, ...this.agents.adding].map((a) => a.key));
    for (const s of this.sessions.values()) {
      const agent = s.archived || s.running ? null : ownChatOf(s.id);
      if (agent && !keys.has(agent)) this.archiveOne(s);
    }
  }

  private takeInit(line: string): void {
    for (const [requestId, session] of this.initRequests) {
      if (!line.includes(requestId)) continue;
      this.initRequests.delete(requestId);
      const models = parseModels(line, requestId);
      if (models) {
        this.models = models;
        saved.models.set(models);
      }
      const commands = parseCommands(line, requestId);
      if (commands) {
        session.commands = commands;
        this.commands = commands;
        saved.commands.set(commands);
      }
      return;
    }
  }

  private takeCancel(line: string): void {
    if (!this.cancelRequests.size || !line.includes("control_response")) return;
    for (const [requestId, { session, id, edit }] of this.cancelRequests) {
      const cancelled = parseCancelled(line, requestId);
      if (cancelled === null) continue;
      this.cancelRequests.delete(requestId);
      const item = session.queue.find((q) => q.id === id);
      session.queue = settleCancel(session.queue, id, cancelled);
      if (cancelled && edit && item) {
        if (item.text.trim()) this.appendDraft(session.id, item.text);
        this.restoreImages(session.id, item.images);
      }
      return;
    }
  }

  private takeLimits(session: Session, seq: number, line: string): void {
    const rank = limitRank(session.running, session.logUpdated, seq, session.live);
    const next = parseRateLimits(line, { session: session.id, seq, rank });
    if (!next) return;
    this.limits = mergeRateLimits(this.limits, next);
    // 重放时每条额度事件都会进来，localStorage 是同步写盘：合并到 1 秒后写一次。
    if (this.limitsSave) return;
    this.limitsSave = setTimeout(() => {
      this.limitsSave = 0;
      saved.limits.set(this.limits);
    }, 1000);
  }

  /** 任务事件没有时间戳，首次看到时记下来，窗口重建后重放还能用。 */
  private stampTasks(session: Session, line: string): void {
    if (!line.includes("task")) return;
    const next = stampTaskTimes(session.thread.tasks.values(), this.taskTimes, Date.now());
    if (!next) return;
    this.taskTimes = next;
    saved.taskTimes.set(next);
  }

  /** 上下文上限按模型记在本地，新会话第一轮就有进度；重放时每轮的 `result` 都会进来，值没变不写盘。 */
  private stampContext(session: Session, line: string): void {
    const next = stampContextWindows(session.thread, line, this.contextWindows);
    if (!next) return;
    this.contextWindows = next;
    saved.contextWindows.set(next);
  }

  /** 问 CLI 当前有哪些模型和命令。不调用模型，也不写进会话记录；每个进程问一次就够。 */
  private requestInit(session: Session): void {
    if (this.initialized.has(session.id)) return;
    this.initialized.add(session.id);
    const requestId = `cchub-init-${crypto.randomUUID()}`;
    this.initRequests.set(requestId, session);
    this.input(session, initializeLine(requestId), (error) => {
      // 失败可以静默，下次再问。
      if (!error) return;
      this.initRequests.delete(requestId);
      this.initialized.delete(session.id);
    });
  }

  /**
   * 点开模型菜单时再问一次最新的模型列表（服务器的 CLI 升级后，已经问过的进程不会再问）。问这个会话的进程，
   * 它不在运行（或在新会话页）就找一个运行中的；都不在就不问，菜单用本地那份。菜单先显示本地那份，回复到了再换。
   */
  refreshModels(session?: Session): void {
    const target = session?.running ? session : [...this.sessions.values()].find((s) => s.running);
    if (!target) return;
    this.initialized.delete(target.id);
    this.requestInit(target);
  }

  draft(key: string): string {
    return this.drafts[key] ?? "";
  }

  /** 拖进输入框、还没发出的文件引用，按草稿分开；只在内存里。 */
  files(key: string): DropRef[] {
    return this.attached[key] ?? [];
  }

  addFiles(key: string, refs: DropRef[]): void {
    const have = this.files(key);
    const fresh = refs.filter((ref) => !have.some((h) => h.path === ref.path));
    if (!fresh.length) return;
    this.attached[key] = [...have, ...fresh];
    this.changed();
  }

  /** 从系统拖进来的文件（项目外的先挂载所在目录，见 `paths.ts` 的 `DropMounts`）。 */
  dropFiles(key: string, paths: string[], cwd: string | undefined): void {
    const { refs, mounts } = this.dropMounts.plan(key, paths, cwd);
    // 先放标签再发请求：回复可能马上到，到时要能找到等它的标签。
    this.addFiles(key, refs);
    for (const m of mounts) void this.send({ type: "mount", device: m.device, path: m.dir });
  }

  /** 文件所在目录挂载完成：等它的标签换掉。不是为文件挂的返回 false。 */
  private takeFileMount(device: string, dir: string, cwd: string | null, error: string | null): boolean {
    const settled = this.dropMounts.settle(device, dir, cwd, error);
    if (!settled) return false;
    for (const { key, path, ref } of settled) this.attached[key] = this.files(key).map((r) => (r.path === path ? ref : r));
    return true;
  }

  removeFile(key: string, path: string): void {
    this.attached[key] = this.files(key).filter((ref) => ref.path !== path);
    this.changed();
  }

  /** 发送时取走文件引用。 */
  takeFiles(key: string): DropRef[] {
    const refs = this.files(key);
    delete this.attached[key];
    return refs;
  }

  images(key: string): PastedImage[] {
    return this.pasted[key] ?? [];
  }

  addImages(key: string, images: PastedImage[]): void {
    if (!images.length) return;
    this.pasted[key] = [...this.images(key), ...images];
    this.changed();
  }

  removeImage(key: string, id: string): void {
    this.pasted[key] = this.images(key).filter((image) => image.id !== id);
    this.changed();
  }

  /** 在界面顶部提示一句（和其他出错提示同一处）。 */
  notify(message: string): void {
    this.error = message;
    this.changed();
  }

  /** 发送时取走截图。 */
  takeImages(key: string): PastedImage[] {
    const images = this.images(key);
    delete this.pasted[key];
    return images;
  }

  /** 没发出去的消息放回输入框时，截图也放回去（排队的消息里只有图片数据，补上标签要用的 id 和尺寸）。 */
  private restoreImages(key: string, images: Queued["images"]): void {
    if (!images?.length) return;
    this.addImages(key, images.map((image) => ("id" in image ? (image as PastedImage) : { ...image, id: crypto.randomUUID(), width: 0, height: 0, originalWidth: 0, originalHeight: 0 })));
  }

  /** 草稿存在本地：切换会话和关窗（WebView 会销毁）都不能丢。 */
  setDraft(key: string, text: string): void {
    if (text) this.drafts[key] = text;
    else delete this.drafts[key];
    saved.drafts.set(this.drafts);
  }

  commandsFor(session?: Session): SlashCommand[] {
    return withResume(session?.commands ?? this.commands);
  }

  attach(session: Session): void {
    if (session.attached) return;
    session.attached = true;
    // 首次打开已停止的分叉时，历史中的 init 可能还在路上，先等它再决定是否需要重新 fork。
    if (session.parent && !session.running) session.syncing = true;
    void this.send({ type: "attach", session: session.id, after: 0 });
  }

  /**
   * `fromHistory`：后退 / 前进触发的切换，不再记进历史。bot 键（`@<bot>`，通知点开、后退前进）打开 bot 对话；智能体的专属对话
   * （通知点开）打开「设备」页里的它。
   */
  select(id: string | null, fromHistory = false): void {
    if (isBotKey(id)) {
      this.openBot(id, fromHistory);
      return;
    }
    const agent = id && ownChatOf(id);
    if (id && agent) {
      if (this.sessions.has(id)) this.pickOwnChat(agent, id);
      this.openAgents(agent);
      return;
    }
    this.setView("home");
    // 侧边对话不单独打开：打开它的主对话，侧边对话在右侧窗格里。
    const target = id ? this.sessions.get(id) : undefined;
    const side = target && this.isSide(target) ? target : undefined;
    if (side) id = side.parent!;
    this.selected = id;
    this.paneFresh = false;
    // 窄屏上窗格盖住整个对话：切过去先看对话，点通知进来时卡片才看得见。
    if (isNarrow()) this.setPane(id, null);
    if (side) {
      this.pickSide(this.sessions.get(id!)!, side.id);
      this.openPane("side");
    }
    if (!fromHistory) this.history.remember(id);
    this.showSettings = false;
    this.showDrawer = false;
    this.sideFloatOpen = false;
    const session = id ? this.sessions.get(id) : undefined;
    if (session) {
      this.attach(session);
      if (session.running) this.requestInit(session);
    }
    this.changed();
  }

  /** 打开一个 bot 的对话：切到 bot 视图。 */
  openBot(key: string, fromHistory = false): void {
    this.setView("bots");
    this.bots.selected = key;
    if (!fromHistory) this.history.remember(key);
    this.showSettings = false;
    this.showDrawer = false;
    this.sideFloatOpen = false;
    this.changed();
  }

  /** 打开「设备」页的一项（左栏、「协同」面板里点参与者）：选中那个智能体，不带就是总览；打开的是第一层，手机上收起列表。 */
  openAgents(sel?: string): void {
    this.setView("agents");
    this.agents.select(sel ?? "auto");
    this.showSettings = false;
    this.showDrawer = false;
    this.sideFloatOpen = false;
    this.changed();
  }

  private setView(id: string): void {
    if (this.view === id) return;
    this.view = id;
    saved.view.set(id);
  }

  /** 后退 / 前进能去的地方：还在、没关闭的会话，列表里还有的 bot。 */
  private isOpen = (id: string): boolean => {
    if (isBotKey(id)) return this.bots.chats.has(id);
    const session = this.sessions.get(id);
    return !!session && !session.archived;
  };

  canGo(step: -1 | 1): boolean {
    return this.history.canGo(step, this.isOpen);
  }

  /** 后退（-1）/ 前进（1），像浏览器一样在看过的会话之间来回。 */
  go(step: -1 | 1): void {
    const target = this.history.go(step, this.isOpen);
    if (target !== undefined) this.select(target, true);
  }

  /** 图标栏的“首页”：回到首页视图并打开新会话页。 */
  goHome(): void {
    this.select(null);
  }

  /** 标题栏的“收起侧栏”：窄屏开关抽屉，否则和再点一次当前视图图标一样。 */
  toggleSide(floating: boolean): void {
    if (isNarrow()) {
      this.showDrawer = !this.showDrawer;
      this.changed();
    } else {
      this.clickView(this.view, floating);
    }
  }

  /**
   * 点图标栏的视图图标。当前视图再点一次：收起或展开会话栏（浮层模式下是开关浮层）；
   * 换视图：切过去并展开。和窄屏抽屉（`showDrawer`）互不干扰。
   */
  clickView(id: string, floating: boolean): void {
    if (id === this.view) {
      if (floating) this.sideFloatOpen = !this.sideFloatOpen;
      else this.setSideCollapsed(!this.sideCollapsed);
    } else {
      this.setView(id);
      if (floating) this.sideFloatOpen = true;
      else this.setSideCollapsed(false);
    }
    this.changed();
  }

  closeSideFloat(): void {
    if (!this.sideFloatOpen) return;
    this.sideFloatOpen = false;
    this.changed();
  }

  private setSideCollapsed(value: boolean): void {
    this.sideCollapsed = value;
    saved.sideCollapsed.set(value);
  }

  openDrawer(): void {
    this.showDrawer = true;
    this.changed();
  }

  /** 系统返回键：先关弹窗，再回会话列表；已在列表时返回 false，由系统退到后台。 */
  back(): boolean {
    if (this.stopping) this.cancelStop();
    else if (this.cache.open) this.closeCache();
    else if (this.showResume) this.closeResume();
    else if (this.pane && this.view === "home") this.closePane();
    else if (this.showWorkspace) this.closeWorkspace();
    else if (this.showSettings && this.url) this.toggleSettings();
    else if (!this.showDrawer) this.openDrawer();
    // bot 列表再按返回：回到会话列表，不直接退到后台。
    else if (this.view !== "home") {
      this.setView("home");
      this.changed();
    } else return false;
    return true;
  }

  dismissError(): void {
    this.error = null;
    this.changed();
  }

  /** 问 hubd 登记了哪些设备、是否在线。hubd 缓存 15 秒，侧栏每分钟问一次。 */
  requestDevices(): void {
    if (this.connection !== "connected") return;
    this.devicesLoading = true;
    void this.send({ type: "devices" });
    this.changed();
  }

  /** 新会话页换设备：选上这台最近用过的项目；一个都没用过就直接打开它的文件夹，没选的话还是原来的。 */
  chooseDevice(device: string): void {
    const last = projectsOn(this.recentWorkspaces(), device)[0];
    if (last) this.chooseWorkspace(last.cwd);
    else this.openWorkspace(device);
  }

  /** 打开文件夹弹窗：带 `device` 直接进那台设备，不带先选设备。顺带刷新设备在线状态（设备列表里显示）。 */
  openWorkspace(device?: string): void {
    this.showWorkspace = true;
    this.mountError = null;
    this.browseTo(device === SERVER_GROUP ? SERVER_DEVICE : device ?? null, null);
    this.requestDevices();
  }

  closeWorkspace(): void {
    this.showWorkspace = false;
    this.changed();
  }

  browseTo(device: string | null, path: string | null): void {
    this.browse = { ...this.browse, device, loading: true, error: null };
    this.browsesInFlight++;
    this.mountError = null;
    void this.send({ type: "browse", device, path });
    this.changed();
  }

  mount(device: string, path: string): void {
    this.mounting = true;
    this.mountError = null;
    void this.send({ type: "mount", device, path });
    this.changed();
  }

  chooseWorkspace(cwd: string): void {
    this.cwd = cwd;
    this.showWorkspace = false;
    saved.cwd.set(cwd);
    // 新打开的文件夹马上进列表；用过的不动，不然点一下就换了位置。
    if (!this.workspaces[cwd]) this.rememberWorkspaces([{ cwd, updated: Date.now() / 1000 }]);
    this.changed();
  }

  private rememberWorkspaces(sessions: Iterable<{ cwd?: string; updated: number; active?: number | null }>): void {
    this.workspaces = mergeWorkspaces(this.workspaces, sessions, Date.now() / 1000);
    saved.workspaces.set(this.workspaces);
  }

  /** 用过的项目目录，最近用过的在前。 */
  recentWorkspaces(): string[] {
    return Object.keys(this.workspaces);
  }

  private sendUser(session: Session, text: string, images: MessageImage[] = []): void {
    const id = crypto.randomUUID();
    const sent = images.map(({ mediaType, data }) => ({ mediaType, data }));
    addSending(session.thread, id, text, sent);
    session.updated = session.active = Math.floor(Date.now() / 1000);
    this.sendInOrder(session, text, sent, (fitted) => this.deliverUser(session, id, userLine(text, id, fitted), false), (reason) => {
      failUser(session.thread, id, reason);
      this.changed();
    });
  }

  /**
   * 按会话排队发用户消息：带图的先把图片压到一条消息放得下（见 images.ts 的 `MESSAGE_IMAGE_BUDGET`），
   * 后发的不能抢到前面。压不下时调 `fail`，不发。
   */
  private sendInOrder(session: Session, text: string, images: MessageImage[], send: (fitted: MessageImage[]) => void, fail: (reason: string) => void): void {
    if (!images.length && !this.sendChains.has(session.id)) {
      send(images);
      return;
    }
    const previous = this.sendChains.get(session.id) ?? Promise.resolve();
    const next = previous
      .then(() => fitImages(images, imageBudget(text)))
      .then(
        (fitted) => send(fitted),
        (error: unknown) => fail(error instanceof Error ? error.message : String(error)),
      );
    this.sendChains.set(session.id, next);
    void next.then(() => {
      if (this.sendChains.get(session.id) === next) this.sendChains.delete(session.id);
    });
  }

  /** 发用户消息并按回执处理（规则见 `uplink.ts` 的 `userAck`）；`retried` 是恢复进程后的那次重发。 */
  private deliverUser(session: Session, id: string, line: string, retried: boolean): void {
    this.input(session, line, (error) => {
      const thread = session.thread;
      const action = userAck(error, userState(thread, id), retried);
      if (action.kind === "ignore") return;
      if (action.kind === "delivered") markDelivered(thread, id);
      else if (action.kind === "retry") {
        if (this.resume(session)) this.deliverUser(session, id, line, true);
        else failUser(thread, id, this.error ?? undefined);
      } else {
        failUser(thread, id, action.reason);
        if (action.notice) this.error = action.notice;
      }
      this.changed();
    }, id);
  }

  /** hubd 说进程没了。没回传的消息：同步中等追上再判（回传可能还在后面），已经重新拉起的是写给新进程的。 */
  private settleExit(session: Session): void {
    onProcessExit(session.thread);
    if (!session.running && !session.syncing) failUnread(session.thread);
  }

  /** 进程已回收：用记录的 ID 恢复，带上待定的模型、重发强度（`resumeChoice`）。 */
  private resume(session: Session): boolean {
    const parent = !session.thread.claudeSessionId && session.parent ? this.sessions.get(session.parent) : undefined;
    // 还没拿到自己 Claude ID 的侧边对话，恢复时要再分叉一次：旧 hubd 不认分叉，会接到主对话的记录上。
    if (parent && !this.supports("fork")) {
      this.notify(FORK_UNSUPPORTED);
      return false;
    }
    if (session.parent && !session.thread.claudeSessionId && (session.syncing || !parent?.thread.claudeSessionId)) {
      this.notify("对话记录还没同步好，请稍后再发一次");
      return false;
    }
    const choice = resumeChoice(this.takePending(session.id), session.thread.effort ?? parent?.thread.effort);
    void this.send({
      type: "start",
      session: session.id,
      resume: session.thread.claudeSessionId ?? parent?.thread.claudeSessionId,
      model: choice.model ?? (parent ? startModel(session.thread.model ?? parent.thread.model) : undefined),
      ...(parent && { fork: true, parent: parent.id, cwd: parent.cwd ?? parent.thread.cwd }),
    });
    session.running = true;
    this.initialized.delete(session.id);
    this.requestInit(session);
    if (choice.effort) this.control(session, setEffortLine(choice.effort), "设置推理强度");
    return true;
  }

  /** 进程不在时选的模型 / 强度存到本地，刷新、重启后照样显示，恢复进程时带上。 */
  private setPending(session: Session, change: PendingChoice): void {
    this.pending = withPending(this.pending, session.id, change);
    saved.pending.set(this.pending);
  }

  private takePending(id: string): PendingChoice | undefined {
    const { pending, rest } = withoutPending(this.pending, id);
    if (!pending) return undefined;
    this.pending = rest;
    saved.pending.set(rest);
    return pending;
  }

  /** 进程在运行（比如别的设备先拉起来了），本机还有没生效的选择：补发给它。 */
  private flushPending(session: Session): void {
    const pending = this.takePending(session.id);
    if (!pending) return;
    if (pending.model) this.setModel(session, pending.model);
    if (pending.effort !== undefined) this.setEffort(session, pending.effort ?? undefined);
  }

  /**
   * 这个对话的「协同」（见 `collab.ts`）。`key` 是会话 ID，或草稿的键（新会话页 `NEW_DRAFT`、侧边对话 `side:<主对话>`）：
   * 会话的存服务器（回复里已是实际的，没设过的按默认），草稿选过的记在窗口里，没动过的跟“新对话默认”。
   */
  collab(key: string): Collab {
    return isDraftKey(key) ? this.collabDrafts.get(key) ?? defaultCollab(this.agents.list.data) : this.agents.sessionState(key).collab;
  }

  setCollab(key: string, collab: Collab): void {
    if (!isDraftKey(key)) {
      this.agents.setSession(key, collab);
      return;
    }
    this.collabDrafts.set(key, collab);
    this.changed();
  }

  /** 读这个对话的「协同」限制（打开对话、连上服务器、点开选单时由「协同」调用）。草稿不读。 */
  refreshCollab(key: string): void {
    if (!isDraftKey(key)) this.agents.loadSession(key);
  }

  /** 开一个新对话并切过去。 */
  newSession(text: string, cwd: string, model: string, effort?: string, images: MessageImage[] = []): void {
    this.startSession(text, cwd, model, effort, images);
  }

  forkSession(parent: Session, text: string, images: MessageImage[] = [], model = parent.thread.model, effort: string | null | undefined = parent.thread.effort): void {
    if (!parent.thread.claudeSessionId || parent.archived || this.isSide(parent)) return;
    if (!this.supports("fork")) {
      this.notify(FORK_UNSUPPORTED);
      return;
    }
    const existing = this.sideSession(parent.id);
    if (existing) this.sendText(existing, text, images);
    else this.startSession(text, parent.cwd ?? parent.thread.cwd, model, effort ?? undefined, images, { parent });
  }

  /** 和一个智能体说第一句：开它的专属对话（听懂、改设置、替你问它的是 Claude，照技能 `tune-agent`；「协同」由服务器固定成只用它）。 */
  openOwnChat(agent: string, text: string, images: MessageImage[] = []): string {
    return this.startSession(text, "/home", "sonnet", undefined, images, { agent });
  }

  /** 添加一家：活由 Claude 在它自己的专属对话里做，停在它那一页看进度。 */
  addAgent(key: string, shown: string): void {
    this.agents.add(key, shown, this.tellAgent(key, addText(key.slice(0, key.indexOf("/")), shown)));
    this.openAgents(key);
  }

  /** 替你在它的专属对话里说一句（添加、建议句、“从服务器上移除”），返回对话编号：还没说过话就开一个，正忙就排着。 */
  tellAgent(agent: string, text: string): string {
    const chat = this.ownChat(agent);
    if (!chat) return this.openOwnChat(agent, text);
    if (chat.thread.phase === "idle") this.sendText(chat, text);
    else this.enqueue(chat, text, "wait");
    return chat.id;
  }

  private startSession(
    text: string, cwd: string | undefined, model: string | undefined, effort: string | undefined, images: MessageImage[], { parent, agent }: { parent?: Session; agent?: string } = {},
  ): string {
    const now = Date.now();
    const id = agent ? ownChatId(agent, now) : (parent ? `side-${now}-` : "") + crypto.randomUUID();
    // 草稿里「协同」选过的先存到新会话的 ID 上再启动：服务器上第一轮就用得上（选过自动的也存：新对话默认关时照样开着）；
    // 没动过的跟默认，不存。没连上时发不出去：草稿留着，重连后再开还在。
    const draftKey = parent ? `side:${parent.id}` : NEW_DRAFT;
    const collab = agent ? undefined : this.collabDrafts.get(draftKey);
    if (collab && this.connection === "connected") {
      this.collabDrafts.delete(draftKey);
      this.agents.setSession(id, collab);
    }
    const title = agent ? ownChatTitle(whoText(agent), text) : text.trim() ? text.split("\n")[0].slice(0, 40) : "截图";
    const session = this.session({ id, title, cwd: cwd ?? null, running: true, updated: null, active: Math.floor(now / 1000), archived: false, parent: parent?.id });
    session.cwd = cwd;
    session.running = true;
    session.attached = true;
    if (parent || agent) this.picks.set(agent ?? parent!.id, id);
    else {
      this.selected = id;
      this.history.remember(id);
      this.showDrawer = false;
    }
    // 第一条消息交给 hubd 在后台概括成标题（`/` 命令不概括），几秒后刷新列表拿到。
    const prompt = agent || text.trimStart().startsWith("/") || !text.trim() ? undefined : text;
    const fork = parent && { resume: parent.thread.claudeSessionId, fork: true, parent: parent.id };
    void this.send({ type: "start", session: id, cwd, title, prompt, model: startModel(model), ...fork });
    if (prompt) for (const delay of TITLE_REFRESH_MS) setTimeout(() => this.refresh(), delay);
    void this.send({ type: "attach", session: id, after: 0 });
    this.requestInit(session);
    if (model) session.thread.model = model;
    if (effort) {
      session.thread.effort = effort;
      this.control(session, setEffortLine(effort), "设置推理强度");
    }
    this.sendUser(session, text, images);
    this.refresh();
    this.changed();
    return id;
  }

  sendText(session: Session, text: string, images: MessageImage[] = []): void {
    if (!images.length && isResumeCommand(text)) {
      this.openResume();
      return;
    }
    // 进程已回收：先恢复，消息写进 FIFO 等它读。
    if (!session.running && !this.resume(session)) {
      this.appendDraft(session.id, text);
      this.restoreImages(session.id, images);
      return;
    }
    // `/model` 回复成功但不生效，要走控制消息。其他命令都原样交给 CLI。
    const model = images.length ? undefined : /^\/model\s+(\S+)\s*$/.exec(text)?.[1];
    if (model) {
      this.setModel(session, model);
      return;
    }
    this.sendUser(session, text, images);
    this.changed();
  }

  /**
   * 一轮进行中再发消息。插入：马上写给 CLI，它在下一个工具结果之后插进这一轮，回传同一 uuid 后移出队列。
   * 等结束：留在本地，这一轮正常结束后合成一条发出。`/` 命令只能等结束。
   */
  enqueue(session: Session, text: string, mode: Queued["mode"], images: MessageImage[] = []): void {
    const id = crypto.randomUUID();
    const sent = images.map(({ mediaType, data }) => ({ mediaType, data }));
    // 队列里留原来的截图（带 id 和尺寸），放回输入框时标签照旧。
    const queuedImages = images.length ? { images } : {};
    if (mode === "insert" && !text.trimStart().startsWith("/")) {
      session.queue = [...session.queue, { id, text, ...queuedImages, mode }];
      session.updated = session.active = Math.floor(Date.now() / 1000);
      const insert = (fitted: MessageImage[]) =>
        this.input(session, userLine(text, id, fitted), (error) => {
          session.queue = settleInsert(session.queue, id, !error);
          // 进程不在时 status 事件会把队列放回输入框，不另外提示。
          const notice = inputNotice(error);
          if (notice) this.error = notice;
          this.changed();
        }, id);
      this.sendInOrder(session, text, sent, insert, (reason) => {
        // 压不下：转成等结束，留着让用户删图或改。
        session.queue = settleInsert(session.queue, id, false);
        this.error = reason;
        this.changed();
      });
    } else {
      session.queue = [...session.queue, { id, text, ...queuedImages, mode: "wait" }];
    }
    this.changed();
  }

  /** 从队列里取回一条等结束的消息（编辑时放回输入框）。 */
  unqueue(session: Session, id: string): string {
    const item = session.queue.find((q) => q.id === id && q.mode === "wait");
    if (!item) return "";
    session.queue = session.queue.filter((q) => q !== item);
    this.restoreImages(session.id, item.images);
    this.changed();
    return item.text;
  }

  private settleQueue(session: Session, interrupted: boolean): void {
    session.queue = confirmInserted(session.queue, session.thread);
    const action = afterTurn(session.queue, session.thread, interrupted);
    if (action === "flush") {
      const text = joinQueued(session.queue);
      const images = joinQueuedImages(session.queue);
      session.queue = [];
      if (text || images.length) this.sendText(session, text, images);
    } else if (action === "restore") {
      this.restoreQueue(session);
    }
  }

  /**
   * 撤回一条还没回传的插入消息。CLI 的回复到了才知道结果（`takeCancel`）：撤回成功就移出队列，
   * `edit` 时放回输入框；来不及（已交给模型）就标成 late，等回传。
   */
  cancelInsert(session: Session, id: string, edit: boolean): void {
    const item = session.queue.find((q) => q.id === id && q.mode === "insert" && !q.cancelling && !q.late);
    if (!item) return;
    const requestId = `cchub-cancel-${crypto.randomUUID()}`;
    this.cancelRequests.set(requestId, { session, id, edit });
    session.queue = session.queue.map((q) => (q === item ? { ...q, cancelling: true } : q));
    this.input(session, cancelInsertLine(requestId, id), (error) => {
      if (!error) return;
      this.cancelRequests.delete(requestId);
      session.queue = session.queue.map((q) => (q.id === id ? { ...q, cancelling: false } : q));
      const notice = controlNotice("撤回", error);
      if (notice) this.error = notice;
      this.changed();
    });
    this.changed();
  }

  private appendDraft(key: string, text: string): void {
    const draft = this.draft(key);
    this.setDraft(key, draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text);
    this.draftRev++;
  }

  /** 被中断或进程结束：没发出的消息放回输入框，不自作主张发出去。没回传的插入消息也一起放回。 */
  private restoreQueue(session: Session): void {
    if (!session.queue.length) return;
    const text = joinQueued(session.queue);
    const images = joinQueuedImages(session.queue);
    session.queue = [];
    for (const [requestId, request] of this.cancelRequests) if (request.session === session) this.cancelRequests.delete(requestId);
    if (text) this.appendDraft(session.id, text);
    this.restoreImages(session.id, images);
    this.changed();
  }

  retry(session: Session, id: string, text: string): void {
    const item = session.thread.items.find((i) => i.kind === "user" && i.id === id);
    const images = item?.kind === "user" ? item.images ?? [] : [];
    removeItem(session.thread, id);
    this.sendText(session, text, images);
  }

  /**
   * 回复卡片。进程已不在：卡片标成失效，不能重试；卡住 / 不合法：解锁并写上原因，可以再点。
   * `shown` 是用户在输入框里打的原文，卡片结束后显示；没发出去时放回输入框。
   */
  private reply(session: Session, ask: Ask, line: string, shown?: string): void {
    // 同步中的卡片可能早就在别处回答过了：追上之前不回（按钮已禁用，这里挡住回车、Esc 快捷键）。
    if (session.syncing) return;
    ask.sent = true;
    ask.error = undefined;
    ask.reply = shown;
    this.input(session, line, (error) => {
      const action = replyAck(error);
      if (action.kind === "ok") return;
      if (action.kind === "expired") ask.expired = true;
      else {
        ask.sent = false;
        ask.reply = undefined;
        ask.error = action.error;
        if (shown) this.appendDraft(session.id, shown);
      }
      this.changed();
    });
    this.changed();
  }

  allow = (session: Session, ask: Ask, always = false) =>
    this.reply(session, ask, allowLine(ask, always));

  deny = (session: Session, ask: Ask, message: string, shown?: string) =>
    this.reply(session, ask, denyLine(ask, message), shown);

  answer = (session: Session, ask: Ask, answers: Record<string, string>) =>
    this.reply(session, ask, answerLine(ask, answers));

  interrupt(session: Session): void {
    markInterrupting(session.thread);
    this.control(session, interruptLine(), "中断");
    this.changed();
  }

  /** 正在干活时先确认，空闲时结束没有损失，直接结束。 */
  askStop(session: Session): void {
    const working = session.thread.phase !== "idle" || runningTasks(session.thread).length > 0;
    if (working) {
      this.stopping = session;
      this.changed();
    } else this.stopSession(session);
  }

  cancelStop(): void {
    this.stopping = null;
    this.archiveAfterStop = false;
    this.changed();
  }

  /** 结束进程。之后再发消息会用 `--resume` 接着聊。 */
  stopSession(session: Session): void {
    this.stopping = null;
    void this.send({ type: "stop", session: session.id });
    session.running = false;
    onProcessExit(session.thread);
    // 进程没回传的消息不算送达，留下重试入口。
    failSending(session.thread);
    this.restoreQueue(session);
    this.initialized.delete(session.id);
    // 不刷新列表：`stop` 可能还没执行完，会把会话又标回运行中。状态由 hubd 推送。
    this.changed();
  }

  /** 关闭会话：从侧边栏移走，进程在运行就一起结束。正在干活时先确认。 */
  askArchive(session: Session): void {
    const working = session.thread.phase !== "idle" || runningTasks(session.thread).length > 0;
    if (working) {
      this.stopping = session;
      this.archiveAfterStop = true;
      this.changed();
    } else this.archive(session);
  }

  archive(session: Session): void {
    this.stopping = null;
    this.archiveAfterStop = false;
    this.archiveOne(session);
    for (const child of this.children.get(session.id) ?? []) {
      if (!child.archived) this.archiveOne(child);
    }
    this.picks.delete(session.id);
    this.setPane(session.id, null);
    this.changed();
  }

  private archiveOne(session: Session): void {
    void this.send({ type: "archive", session: session.id, archived: true });
    if (session.running) {
      session.running = false;
      onProcessExit(session.thread);
      failSending(session.thread);
      this.initialized.delete(session.id);
    }
    session.archived = true;
    this.restoreQueue(session);
    if (this.selected === session.id) this.selected = null;
  }

  openResume(): void {
    this.showResume = true;
    this.changed();
  }

  closeResume(): void {
    this.showResume = false;
    this.changed();
  }

  /** 找回关闭的会话：回到侧边栏并打开，发消息时用 `--resume` 接着聊。 */
  askRename(session: Session): void {
    this.renaming = session;
    this.changed();
  }

  cancelRename(): void {
    this.renaming = null;
    this.changed();
  }

  /** 先改本地标题；列表下次刷新时以 hubd 记的为准（hubd 拒绝时会回报错，标题随刷新变回去）。 */
  rename(session: Session, title: string): void {
    this.renaming = null;
    const next = title.trim();
    if (next && next !== session.title) {
      session.title = next;
      void this.send({ type: "rename", session: session.id, title: next });
    }
    this.changed();
  }

  unarchive(session: Session): void {
    void this.send({ type: "archive", session: session.id, archived: false });
    session.archived = false;
    this.showResume = false;
    this.select(session.id);
    this.changed();
  }

  archivedSessions(): Session[] {
    return this.mainSessions(true).sort((a, b) => sortKey(b) - sortKey(a));
  }

  /** 当前会话（或新会话页）开着的右侧窗格。 */
  get pane(): PaneId | null {
    return this.panes[this.selected ?? NEW_DRAFT] ?? null;
  }

  private setPane(id: string | null, pane: PaneId | null): void {
    if (pane) this.panes[id ?? NEW_DRAFT] = pane;
    else delete this.panes[id ?? NEW_DRAFT];
    saved.panes.set(this.panes);
  }

  openPane(pane: PaneId): void {
    this.paneFresh = this.pane !== pane;
    this.setPane(this.selected, pane);
    this.changed();
  }

  /** 同一个窗格再点一次就关上。 */
  togglePane(pane: PaneId): void {
    if (this.pane === pane) this.closePane();
    else this.openPane(pane);
  }

  closePane(): void {
    this.setPane(this.selected, null);
    this.taskOutput = null;
    this.changed();
  }

  openTasks(): void {
    this.openPane("tasks");
  }

  toggleVerbose(): void {
    this.verbose = !this.verbose;
    saved.verbose.set(this.verbose);
    this.changed();
  }

  stopTask(session: Session, taskId: string): void {
    this.control(session, stopTaskLine(taskId), "停止任务");
  }

  requestUsage(): void {
    if (this.usage.loading) return;
    this.usage = { ...this.usage, loading: true, error: null };
    // 按客户端时区切日期：东八区传 480。
    void this.hub.send({ type: "usage", tz_offset: -new Date().getTimezoneOffset() }).catch((error) => {
      this.usage = { ...this.usage, loading: false, error: String(error) };
      this.changed();
    });
    this.changed();
  }

  /** 打开「本机缓存」面板，顺带查一次位置和占用。 */
  openCache(): void {
    this.cache = { ...this.cache, open: true, error: null };
    this.runCache("info");
    this.changed();
  }

  closeCache(): void {
    this.cache = { ...this.cache, open: false };
    this.changed();
  }

  /** 磁盘上的会话内容和图片由 Rust 客户端清；窗口内存里记着的图（`imageCache.ts`）一起清掉。 */
  clearCache(): void {
    clearImages();
    this.runCache("clear");
  }

  /** 弹出系统的文件夹选择框，搬到选中的位置（只有桌面端）。失败时缓存留在原处，面板显示原因。 */
  moveCache(): void {
    this.runCache("move");
  }

  /** 改总量上限（字节），调低了本机马上删掉最久没打开的。 */
  setCacheLimit(limit: number): void {
    this.runCache("limit", limit);
  }

  private runCache(op: CacheOp, limit?: number): void {
    if (this.cache.busy) return;
    this.cache = { ...this.cache, busy: op, error: null };
    this.changed();
    this.hub.cache(op, limit).then(
      (info) => {
        this.cache = { ...this.cache, info, busy: null };
        this.changed();
      },
      (error) => {
        this.cache = { ...this.cache, busy: null, error: String(error) };
        this.changed();
      },
    );
  }

  /** 问一次服务器负载。`refresh` 和开着的「服务器」窗格调用；没连上、旧 hubd 不支持时不发。发送失败不提示，下次照样问。 */
  requestHostLoad(): void {
    if (this.connection !== "connected" || this.hostLoad.unsupported) return;
    void this.hub.send({ type: "host_load" }).catch(() => undefined);
  }

  /** 对话里派活、讨论那一块的后台输出：展开时读，在跑时由块定时再读（同 `readTaskOutput`，只是存进 `execOutputs`）。 */
  readExecOutput(path: string): void {
    void this.send({ type: "task_output", path });
    if (this.execOutputs.has(path)) return;
    this.execOutputs.set(path, { text: null, error: null });
    for (const old of this.execOutputs.keys()) {
      if (this.execOutputs.size <= EXEC_OUTPUTS_MAX) break;
      this.execOutputs.delete(old);
    }
    this.changed();
  }

  readTaskOutput(path: string): void {
    void this.send({ type: "task_output", path });
    // 轮询同一个任务时不刷新界面，等结果回来、内容变了再刷新。
    if (this.taskOutput?.path === path) return;
    this.taskOutput = { path, text: null, error: null };
    this.changed();
  }

  setModel(session: Session, model: string): void {
    // `/model` 回复成功但不生效，必须走控制消息；它不进会话记录，模型看不到。
    // 进程已回收时写进 FIFO 会丢，先记在本地，下次发消息恢复进程时带上。
    const previous = session.thread.model;
    // 一轮进行中：这一轮剩下的回复仍是旧模型，下个 `system/init` 才生效。
    if (session.thread.phase !== "idle") session.thread.nextModel = model;
    if (session.running) {
      this.input(session, setModelLine(model), (error) => {
        const action = choiceAck("切换模型", error);
        if (action.kind === "ok") return;
        session.thread.nextModel = undefined;
        if (action.kind === "pending") this.setPending(session, { model });
        else {
          session.thread.model = previous;
          if (action.notice) this.error = action.notice;
        }
        this.changed();
      });
    } else this.setPending(session, { model });
    session.thread.model = model;
    this.changed();
  }

  /** 新会话用的模型：用户选的默认，没选过就是 CLI 默认指向的具体模型。 */
  get defaultModel(): string | undefined {
    return defaultModelFor(this.models, this.defaults.model);
  }

  /** 新会话用的强度、“恢复默认”恢复到的强度；undefined 表示跟随模型。 */
  get defaultEffort(): string | undefined {
    return defaultEffortFor(this.models, this.defaultModel, this.defaults.effort);
  }

  setDefaults(change: { model?: string; effort?: string | null }): void {
    const next = { ...this.defaults };
    if (change.model) next.model = change.model;
    if (change.effort !== undefined) next.effort = change.effort ?? undefined;
    this.defaults = next;
    saved.defaults.set(next);
    this.changed();
  }

  /** `undefined` 跟随模型。进程没在运行时记在本地，恢复时带上。 */
  setEffort(session: Session, effort?: string): void {
    if (session.running) {
      this.input(session, setEffortLine(effort ?? null), (error) => {
        const action = choiceAck("设置推理强度", error);
        if (action.kind === "pending") this.setPending(session, { effort: effort ?? null });
        else if (action.kind === "rejected" && action.notice) {
          this.error = action.notice;
          this.changed();
        }
      });
    } else this.setPending(session, { effort: effort ?? null });
    session.thread.effort = effort;
    this.changed();
  }
}
