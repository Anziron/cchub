/**
 * 设备 / 智能体配置页和输入框「协同」的状态：登记表（`list`）、派活记录（`log`）、排队的活（`queue`）、托管记录（`changes`）、
 * 改配置（`set`）、撤销托管改动（`undo`）、交回托管（`unlock`）、对话的参与者和「协同」限制（`participants` / `session-set`）、
 * 讨论原话（`talk`）、待批准（`approvals`，群聊里的请示卡片；点卡片是 `decide`）。`store.ts` 持有一个实例（`store.agents`），把 `agents` 事件和旧 hubd 的报错转给它；发送由
 * `store.ts` 给的 `host.send` 完成（hubd 原样交给服务器上的 `cc-agents hub <op>`）。解析和校验在 `agents.ts`。
 *
 * 回复里只有 `op`、没有请求编号，所以：`list` / `log` / `queue` / `changes` 同一时间各只问一次（在读时又要最新的，
 * 回来后再读一次）；`set` / `undo` / `unlock` 排成一队一个个发（回复一定对得上正在发的那个，成功的都重读托管记录）；
 * `participants` / `session-set` 按回复里的 `session`、`talk` 和 `decide` 按回复里的 `id` 对应，出错时回复里没有这些，这个 op
 * 所有在等的请求一起报错。待批准一次读全部再按会话分（按会话分开问，回复对不上是哪个会话的）。
 */
import type { UiEvent } from "./generated/UiEvent.ts";
import {
  COLLAB_AUTO,
  decideBody,
  isAgentsAbsent,
  isAgentsUnsupported,
  OLD_HUBD,
  parseAgentList,
  setServerNames,
  parseApprovals,
  parseChanges,
  parseDecide,
  parseLog,
  parseParticipants,
  parseQueue,
  parseSessionReply,
  parseTalk,
  participantsBody,
  sessionSetBody,
  setBody,
  talkBody,
  undoBody,
  addingSessionBody,
  unlockBody,
  validSel,
  type AddingItem,
  type AgentList,
  type AgentSel,
  type Approval,
  type Change,
  type Collab,
  type LogRecord,
  type Parsed,
  type Participant,
  type QueueItem,
  type Talk,
} from "./agents.ts";

/** 一份读来的数据：还没有时 `data` 为 null；失败时保留上一次的结果，同时带错误。 */
export interface Load<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export interface SaveState {
  saving: boolean;
  error: string | null;
}

/** 一个对话的「协同」：限制和参与者（一个 `participants` 请求一起读回来）。 */
export interface SessionState {
  /** 读到之前是自动，看 `loaded`。 */
  collab: Collab;
  participants: Participant[];
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  error: string | null;
}

/** `store.ts` 给的：发请求（失败时 Promise 拒绝）、有没有连上、刷新界面。 */
export interface AgentsHost {
  send(op: string, body: string): Promise<void>;
  connected(): boolean;
  changed(): void;
}

const empty = <T>(): Load<T> => ({ data: null, loading: false, error: null });
const NOT_CONNECTED = "没有连上服务器";
const DISCONNECTED = "连接已断开";

type ReadOp = "list" | "log" | "queue" | "changes" | "approvals";
/** 改登记表的操作：回复都是整份登记表，排成一队一个个发。 */
type WriteOp = "set" | "undo" | "unlock" | "adding-session";

export class AgentsStore {
  list: Load<AgentList> = empty();
  log: Load<LogRecord[]> = empty();
  queue: Load<QueueItem[]> = empty();
  changes: Load<Change[]> = empty();
  /** 待批准（全部会话的，还开着的和 7 天内的），新的在前。 */
  approvals: Load<Approval[]> = empty();
  /** 读到过还在等你点的请示（只在内存里）：定了以后群聊照样把它留在原处（`groupChat.ts` 的 `seen`）。 */
  private pendingSeen = new Set<string>();
  /** 服务器上的 cc-agents 还不认 `approvals`（12-16 之前的）：不再问，重连后再试。 */
  private approvalsGone = false;
  /** 上一次读回来的原文：一样就不换掉列表。 */
  private approvalsJson: string | null = null;
  /** 旧 hubd 不认识 `agents`：不再问，重连后再试。 */
  unsupported = false;
  /** 服务器没装登记表：「设备」页、「协同」按钮、@ 菜单都不显示，也不再问；重连后问一次，读到了才又显示（中间不闪）。 */
  absent = false;
  /** 配置页里选中的一项（只在内存里）。 */
  selected: AgentSel = "auto";
  /** 刚点了“添加”、服务器还没回的那一家。 */
  private starting: AddingItem | null = null;
  /** 两个记录页只看这一个智能体的（从它的页面进来）；null 是全部。 */
  only: string | null = null;
  /** 第二层（右边原地打开）：开在哪一项里、是哪一页（智能体的 model，总览的 rules）。 */
  private opened: { sel: AgentSel; item: string } | null = null;
  /** 保存状态，按键：`set` 是路径，撤销是 `undo:<编号>`，交回托管是 `unlock:<执行器>.<字段>`。 */
  private saves = new Map<string, SaveState>();
  private sessions = new Map<string, SessionState>();
  /** 正在保存的限制改之前（服务器上已存下）的值：保存失败时退回去。 */
  private sessionBefore = new Map<string, Collab>();
  /** 每个对话还有几个 `session-set` 在等回复：最后一个回来才算存完。 */
  private sessionSaves = new Map<string, number>();
  private talks = new Map<string, Load<Talk>>();
  /** 点卡片的保存状态，按待批准的编号。 */
  private decisions = new Map<string, SaveState>();
  /** 在读的时候又要最新的：回来后再读一次（读的 op，或 `s:<会话>`）。 */
  private again = new Set<string>();
  private writes: { op: WriteOp; key: string; body: string }[] = [];
  private writing: { op: WriteOp; key: string } | null = null;
  private open = false;
  private host: AgentsHost;

  constructor(host: AgentsHost) {
    this.host = host;
  }

  /** 配置页开着（挂载 / 卸载时由界面调用）：开着时连上服务器会自动重新读。 */
  setOpen(open: boolean): void {
    this.open = open;
  }

  /** 选中一项（左栏、顶上的路径）：打开的是它的第一层。`only`：记录页只看这一个智能体的。 */
  select(sel: AgentSel, only: string | null = null): void {
    this.selected = sel;
    this.only = only;
    this.opened = null;
    this.host.changed();
  }

  /** 选中项：登记表变了、选中的执行器没了就回到自动指派。 */
  get current(): AgentSel {
    return validSel(this.selected, [...(this.list.data?.agents ?? []), ...this.adding]);
  }

  /** 正在添加的：登记表里记着的，加上刚点了、服务器还没回的那一个（页面和它的对话不会一闪就没）。 */
  get adding(): AddingItem[] {
    const known = this.list.data?.adding ?? [];
    return this.starting && !known.some((a) => a.key === this.starting!.key) ? [...known, this.starting] : known;
  }

  /** 开始添加一家：`session` 是它的专属对话（`store.addAgent` 刚开的）。保存状态的键是 `adding`。 */
  add(key: string, shown: string, session: string): void {
    this.starting = { key, shown, session, started: new Date().toISOString(), step: "install" };
    this.write("adding-session", "adding", addingSessionBody(key, session));
  }

  /**
   * 在当前选中的一项里打开第二层。登记表读到了就按页面上显示的那一项（选中的智能体没了就是总览）；还没读到（demo 参数、
   * 刚打开）就记在选中的那一项上，读到后对得上才显示。
   */
  openLayer(item: string): void {
    if (this.list.data) this.selected = this.current;
    this.opened = { sel: this.selected, item };
    this.host.changed();
  }

  /** 回到第一层（顶上的路径）。 */
  closeLayer(): void {
    this.opened = null;
    this.host.changed();
  }

  /** 开着的第二层；选中项变了（智能体从登记表里没了，回到了总览）就不算。 */
  get layer(): string | null {
    return this.opened && this.opened.sel === this.current ? this.opened.item : null;
  }

  /** 读登记表、派活记录、排队的活和托管记录。已经在读的不重复问。 */
  refresh(): void {
    if (this.unsupported) return;
    for (const op of ["list", "log", "queue", "changes"] as const) this.read(op);
    // 总览“要你处理”里有等你批准的请示（12-17）。
    if (!this.approvalsGone) this.read("approvals");
    this.host.changed();
  }

  /** 对话里刚改好了智能体的一项（`store.ts` 从命令结果里认出来的）：页面开着就重读，左边马上跟着变；没开着，打开时会读。 */
  tuned(): void {
    if (!this.open || this.unsupported) return;
    this.read("list", true);
    this.read("changes", true);
  }

  /** 只重读派活记录：智能体页写着它现在在做什么。 */
  readLog(): void {
    if (!this.unsupported) this.read("log", true);
  }

  /** 「协同」面板要登记表：还没有、也没在读时读一次（不连带派活记录和排队）。 */
  ensureList(): void {
    if (!this.unsupported && !this.list.data && !this.list.loading) {
      this.read("list");
      this.host.changed();
    }
  }

  /** 只重读登记表（「协同」面板的“重新读取”）。 */
  refreshList(): void {
    if (this.unsupported) return;
    this.read("list");
    this.host.changed();
  }

  private load(op: ReadOp): Load<unknown> {
    return this[op] as Load<unknown>;
  }

  /** `fresh`：要改动之后的内容，在读的那次可能是改动前问的，回来后再读一次。 */
  private read(op: ReadOp, fresh = false): void {
    const state = this.load(op);
    if (state.loading) {
      if (fresh) this.again.add(op);
      return;
    }
    if (!this.host.connected()) {
      state.error = NOT_CONNECTED;
      return;
    }
    state.loading = true;
    state.error = null;
    this.transmit(op, "", () => this.failRead(op, DISCONNECTED));
  }

  /** 发一个请求；发不出去时调用 `fail`（连接层的原因记在日志里没有意义，界面只说断开）。 */
  private transmit(op: string, body: string, fail: (reason: string) => void): void {
    this.host.send(op, body).catch((error) => {
      fail(error instanceof Error ? error.message : String(error));
      this.host.changed();
    });
  }

  private failRead(op: ReadOp, reason: string): void {
    const state = this.load(op);
    if (!state.loading) return;
    state.loading = false;
    state.error = reason;
  }

  /** 改一项配置（路径见 `agents.ts` 的 `settingPath` / `agentPath`），手动改过的项服务器会锁定。成功后用回复里的整份登记表替换 `list`。 */
  set(path: string, value: unknown): void {
    this.write("set", path, setBody(path, value));
  }

  /** 撤销一条托管改动（恢复旧值并锁定；服务器查“之后又改过”）。保存状态的键是 `undo:<编号>`。 */
  undo(id: string): void {
    this.write("undo", `undo:${id}`, undoBody(id));
  }

  /** 交回托管：去掉某一项的锁定，下一趟探测接管。保存状态的键是 `unlock:<执行器>.<字段>`。 */
  unlock(agent: string, field: string): void {
    this.write("unlock", `unlock:${agent}.${field}`, unlockBody(agent, field));
  }

  private write(op: WriteOp, key: string, body: string): void {
    if (this.unsupported) {
      // 就近说清楚（撤销框、马上恢复不会悄悄没反应）。
      this.saves.set(key, { saving: false, error: OLD_HUBD });
      this.host.changed();
      return;
    }
    this.saves.set(key, { saving: true, error: null });
    this.writes.push({ op, key, body });
    this.pump();
    this.host.changed();
  }

  /** 一次只发一个：回复里没有路径，靠顺序对应。 */
  private pump(): void {
    if (this.writing !== null) return;
    const next = this.writes.shift();
    if (!next) return;
    if (!this.host.connected()) {
      this.saves.set(next.key, { saving: false, error: NOT_CONNECTED });
      this.pump();
      return;
    }
    this.writing = { op: next.op, key: next.key };
    this.transmit(next.op, next.body, (reason) => this.finishWrite(next.op, reason));
  }

  /** 改完：记下结果；成功的都会留一条改动记录，重读托管记录。 */
  private finishWrite(op: WriteOp, error: string | null): void {
    const active = this.writing;
    if (active === null || active.op !== op) return;
    this.writing = null;
    // 同一个键后面还排着（两处同时撤销同一条）：最后那次回来才算存完。
    if (!this.writes.some((w) => w.key === active.key)) this.saves.set(active.key, { saving: false, error });
    if (error === null) this.read("changes", true);
    this.pump();
  }

  /** 某个路径的保存状态（保存中、失败原因）。 */
  saveState(path: string): SaveState {
    return this.saves.get(path) ?? { saving: false, error: null };
  }

  /** 关掉某个路径的保存错误（界面改了输入、点了知道了）。 */
  dismissSave(path: string): void {
    const state = this.saves.get(path);
    if (!state?.error) return;
    this.saves.set(path, { ...state, error: null });
    this.host.changed();
  }

  // ---- 对话的「协同」：限制和参与者 ----

  sessionState(id: string): SessionState {
    return this.sessions.get(id) ?? { collab: COLLAB_AUTO, participants: [], loaded: false, loading: false, saving: false, error: null };
  }

  private patchSession(id: string, patch: Partial<SessionState>): void {
    this.sessions.set(id, { ...this.sessionState(id), ...patch });
  }

  /** 读这个对话的参与者和限制；在读时又要读的，回来后再读一次（Claude 刚派了活，要最新的）。 */
  loadSession(id: string): void {
    if (this.unsupported) return;
    if (this.sessionState(id).loading) {
      this.again.add(`s:${id}`);
      return;
    }
    if (!this.host.connected()) {
      this.patchSession(id, { error: NOT_CONNECTED });
      this.host.changed();
      return;
    }
    this.patchSession(id, { loading: true, error: null });
    this.transmit("participants", participantsBody(id), (reason) => this.patchSession(id, { loading: false, error: reason }));
    this.host.changed();
  }

  /** 改这个对话的限制（自动不存）。马上显示新的；失败时退回改之前的。 */
  setSession(id: string, collab: Collab): void {
    if (this.unsupported) return;
    if (!this.host.connected()) {
      this.patchSession(id, { error: NOT_CONNECTED });
      this.host.changed();
      return;
    }
    const state = this.sessionState(id);
    if (!this.sessionBefore.has(id)) this.sessionBefore.set(id, state.collab);
    this.sessionSaves.set(id, (this.sessionSaves.get(id) ?? 0) + 1);
    this.patchSession(id, { saving: true, error: null, collab });
    this.transmit("session-set", sessionSetBody(id, collab), (reason) => this.failSession(id, reason));
    this.host.changed();
  }

  // ---- 待批准：群聊里的请示卡片 ----

  /** 读待批准（群聊打开时、有在跑的派活时定时）；在读时又要的，回来后再读一次。界面不显示在读，不用重画。 */
  readApprovals(): void {
    if (this.unsupported || this.approvalsGone) return;
    this.read("approvals", true);
  }

  /** 这个会话的待批准，新的在前。 */
  approvalsOf(session: string): Approval[] {
    return (this.approvals.data ?? []).filter((a) => a.session === session);
  }

  /** 读到过这一条还在等你点。 */
  readonly seen = (id: string): boolean => this.pendingSeen.has(id);

  /** 点了卡片：批准 / 拒绝。先点的算数，回复里是那一条现在的样子（别处先定了的照它显示）。 */
  decide(id: string, decision: "allow" | "deny"): void {
    if (this.unsupported || !this.host.connected()) {
      this.decisions.set(id, { saving: false, error: this.unsupported ? OLD_HUBD : NOT_CONNECTED });
      this.host.changed();
      return;
    }
    this.decisions.set(id, { saving: true, error: null });
    this.transmit("decide", decideBody(id, decision), (reason) => this.decisions.set(id, { saving: false, error: reason }));
    this.host.changed();
  }

  /** 某张卡片的保存状态。 */
  decision(id: string): SaveState {
    return this.decisions.get(id) ?? { saving: false, error: null };
  }

  private finishDecide(json: string | null, error: string | null): void {
    const parsed = this.reply(json, error, parseDecide);
    if (parsed.error === null) {
      const rec = parsed.value.approval;
      const data = this.approvals.data ?? [];
      const at = data.findIndex((a) => a.id === rec.id);
      const next = at < 0 ? [rec, ...data] : data.map((a, i) => (i === at ? rec : a));
      this.approvals = { ...this.approvals, data: next };
      this.decisions.set(rec.id, { saving: false, error: null });
      return;
    }
    for (const [id, state] of this.decisions) if (state.saving) this.decisions.set(id, { saving: false, error: parsed.error });
  }

  // ---- 讨论原话 ----

  talk(id: string): Load<Talk> {
    return this.talks.get(id) ?? empty();
  }

  /** 读一场讨论的原话（展开记录时）；再读时保留上一次的。 */
  loadTalk(id: string): void {
    if (this.unsupported) return;
    const state = this.talk(id);
    if (state.loading) return;
    if (!this.host.connected()) {
      this.talks.set(id, { ...state, error: NOT_CONNECTED });
      this.host.changed();
      return;
    }
    this.talks.set(id, { data: state.data, loading: true, error: null });
    this.transmit("talk", talkBody(id), (reason) => this.talks.set(id, { ...this.talk(id), loading: false, error: reason }));
    this.host.changed();
  }

  // ---- 来自 store.ts ----

  /** `agents` 事件。 */
  onEvent(event: Extract<UiEvent, { type: "agents" }>): void {
    const { op, json, error } = event;
    if (error && isAgentsAbsent(error)) {
      this.absent = true;
      this.unsupported = true;
      this.failAll(error);
      return;
    }
    switch (op) {
      case "list":
        this.finishRead("list", json, error, parseAgentList);
        this.absent = false;
        if (this.list.data) setServerNames(this.list.data.names);
        break;
      case "log":
        this.finishRead("log", json, error, parseLog);
        break;
      case "queue":
        this.finishRead("queue", json, error, parseQueue);
        break;
      case "changes":
        this.finishRead("changes", json, error, parseChanges);
        break;
      case "approvals":
        if (error?.includes("不认识的操作")) this.approvalsGone = true;
        if (json !== null && json === this.approvalsJson && !error) {
          // 和上一次一模一样：列表不换，卡片不用重画。
          this.approvals = { ...this.approvals, loading: false, error: null };
          if (this.again.delete("approvals")) this.read("approvals");
          break;
        }
        if (json !== null && !error) this.approvalsJson = json;
        this.finishRead("approvals", json, error, parseApprovals);
        for (const a of this.approvals.data ?? []) if (a.status === "pending") this.pendingSeen.add(a.id);
        break;
      case "decide":
        this.finishDecide(json, error);
        break;
      case "set":
      case "undo":
      case "unlock":
      case "adding-session": {
        const parsed = this.reply(json, error, parseAgentList);
        if (parsed.error === null) {
          this.list = { data: parsed.value, loading: this.list.loading, error: null };
          setServerNames(parsed.value.names);
        }
        this.finishWrite(op, parsed.error);
        if (op !== "adding-session") break;
        this.starting = null;
        // 没加成多半是登记表变了（刚在别处加上）：读一次最新的。
        if (parsed.error !== null) this.read("list", true);
        break;
      }
      case "participants":
        this.finishParticipants(json, error);
        break;
      case "session-set":
        this.finishSessionSet(json, error);
        break;
      case "talk":
        this.finishTalk(json, error);
        break;
    }
  }

  private reply<T>(json: string | null, error: string | null, parse: (text: string) => Parsed<T>): Parsed<T> {
    if (error) return { value: null, error };
    if (json === null) return { value: null, error: "服务器没有返回内容" };
    return parse(json);
  }

  private finishRead<T>(op: ReadOp, json: string | null, error: string | null, parse: (text: string) => Parsed<T>): void {
    const parsed = this.reply(json, error, parse);
    // 失败时保留上一次的结果，界面同时提示错误。
    this[op] = { data: parsed.error === null ? (parsed.value as never) : this[op].data, loading: false, error: parsed.error } as never;
    if (this.again.delete(op)) this.read(op);
  }

  private finishParticipants(json: string | null, error: string | null): void {
    const parsed = this.reply(json, error, parseParticipants);
    if (parsed.error === null) {
      const { session, collab, participants } = parsed.value;
      // 正在存的限制以界面上的为准：这次读可能是保存前问的。
      this.patchSession(session, { participants, loaded: true, loading: false, error: null, ...(this.sessionState(session).saving ? {} : { collab }) });
      if (this.again.delete(`s:${session}`)) this.loadSession(session);
      return;
    }
    // 出错的回复没有 `session`：在等的都报错。
    for (const [id, state] of this.sessions) {
      if (!state.loading) continue;
      this.again.delete(`s:${id}`);
      this.patchSession(id, { loading: false, error: parsed.error });
    }
  }

  private finishSessionSet(json: string | null, error: string | null): void {
    const parsed = this.reply(json, error, parseSessionReply);
    if (parsed.error === null) {
      const { session, collab } = parsed.value;
      const left = (this.sessionSaves.get(session) ?? 1) - 1;
      if (left > 0) {
        // 后面还有在存的：界面仍显示最后选的；这次存下的记成“改之前”，后面那次失败就退回到它。
        this.sessionSaves.set(session, left);
        this.sessionBefore.set(session, collab);
        return;
      }
      this.sessionSaves.delete(session);
      this.sessionBefore.delete(session);
      this.patchSession(session, { collab, saving: false, error: null });
      return;
    }
    for (const [id, state] of this.sessions) if (state.saving) this.failSession(id, parsed.error);
  }

  private finishTalk(json: string | null, error: string | null): void {
    const parsed = this.reply(json, error, parseTalk);
    if (parsed.error === null) {
      this.talks.set(parsed.value.id, { data: parsed.value, loading: false, error: null });
      return;
    }
    for (const [id, state] of this.talks) if (state.loading) this.talks.set(id, { ...state, loading: false, error: parsed.error });
  }

  /** 保存限制失败：退回改之前的值，记下原因。 */
  private failSession(id: string, reason: string): void {
    const before = this.sessionBefore.get(id) ?? this.sessionState(id).collab;
    this.sessionBefore.delete(id);
    this.sessionSaves.delete(id);
    this.patchSession(id, { saving: false, error: reason, collab: before });
  }

  /** 旧 hubd 的报错（`store.ts` 在通用错误处理之前问一次）；是就地处理掉，返回 true。 */
  onUnsupported(message: string): boolean {
    if (!isAgentsUnsupported(message)) return false;
    this.unsupported = true;
    this.failAll(OLD_HUBD);
    return true;
  }

  /** 连上了（含重连）：旧 hubd、旧 cc-agents 可能升级过，再试；配置页开着就重新读。 */
  connected(): void {
    this.unsupported = false;
    this.approvalsGone = false;
    if (this.open) this.refresh();
    else if (this.absent) this.read("list");
  }

  /** 断线：在等的请求都不会有回复了。 */
  disconnected(): void {
    this.failAll(DISCONNECTED);
  }

  private failAll(reason: string): void {
    for (const op of ["list", "log", "queue", "changes", "approvals"] as const) this.failRead(op, reason);
    this.again.clear();
    this.writes = [];
    for (const [key, state] of this.saves) if (state.saving) this.saves.set(key, { saving: false, error: reason });
    this.writing = null;
    for (const [id, state] of this.sessions) {
      if (state.saving) this.failSession(id, reason);
      if (state.loading) this.patchSession(id, { loading: false, error: reason });
    }
    for (const [id, state] of this.talks) if (state.loading) this.talks.set(id, { ...state, loading: false, error: reason });
    for (const [id, state] of this.decisions) if (state.saving) this.decisions.set(id, { saving: false, error: reason });
  }
}
