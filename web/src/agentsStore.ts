/**
 * 设备 / 智能体配置页的状态：登记表（`list`）、派活记录（`log`）、排队的活（`queue`）、改配置（`set`）、
 * 对话里手动指定的执行器（`session-get` / `session-set`）。`store.ts` 持有一个实例（`store.agents`），
 * 把 `agents` 事件和旧 hubd 的报错转给它；发送由 `store.ts` 给的 `host.send` 完成（hubd 原样交给服务器上的
 * `cc-agents hub <op>`）。解析和校验在 `agents.ts`。
 *
 * 回复里只有 `op`、没有请求编号，所以：`list` / `log` / `queue` 同一时间各只问一次；`set` 排队一个个发
 * （回复一定对得上正在改的那个路径）；`session-get` / `session-set` 按回复里的 `session` 对应，出错时回复里没有
 * `session`，这个 op 所有在等的请求一起报错。
 */
import type { UiEvent } from "./generated/UiEvent.ts";
import {
  isAgentsUnsupported,
  OLD_HUBD,
  parseAgentList,
  parseLog,
  parseQueue,
  parseSessionReply,
  sessionGetBody,
  sessionSetBody,
  setBody,
  validSel,
  type AgentList,
  type AgentSel,
  type LogRecord,
  type Parsed,
  type QueueItem,
  type SessionChoice,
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

export interface SessionState {
  /** `null` 没有手动指定（按自动或总开关）；读到之前也是 null，看 `loaded`。 */
  value: SessionChoice | null;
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

type ReadOp = "list" | "log" | "queue";

export class AgentsStore {
  list: Load<AgentList> = empty();
  log: Load<LogRecord[]> = empty();
  queue: Load<QueueItem[]> = empty();
  /** 旧 hubd 不认识 `agents`：不再问，重连后再试。 */
  unsupported = false;
  /** 配置页里选中的一项（只在内存里）。 */
  selected: AgentSel = "auto";
  private saves = new Map<string, SaveState>();
  private sessions = new Map<string, SessionState>();
  /** 正在保存的指定改之前的值：保存失败时退回去。 */
  private sessionBefore = new Map<string, SessionChoice | null>();
  private setQueue: { path: string; value: unknown }[] = [];
  private setActive: string | null = null;
  private open = false;
  private host: AgentsHost;

  constructor(host: AgentsHost) {
    this.host = host;
  }

  /** 配置页开着（挂载 / 卸载时由界面调用）：开着时连上服务器会自动重新读。 */
  setOpen(open: boolean): void {
    this.open = open;
  }

  select(sel: AgentSel): void {
    this.selected = sel;
    this.host.changed();
  }

  /** 选中项：登记表变了、选中的执行器没了就回到自动指派。 */
  get current(): AgentSel {
    return validSel(this.selected, this.list.data?.agents ?? []);
  }

  /** 读登记表、派活记录和排队的活。已经在读的不重复问。 */
  refresh(): void {
    if (this.unsupported) return;
    for (const op of ["list", "log", "queue"] as const) this.read(op);
    this.host.changed();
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

  private read(op: ReadOp): void {
    const state = this.load(op);
    if (state.loading) return;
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

  /** 改一项配置（路径见 `agents.ts` 的 `settingPath` / `agentPath`）。成功后用回复里的整份登记表替换 `list`。 */
  set(path: string, value: unknown): void {
    if (this.unsupported) return;
    this.saves.set(path, { saving: true, error: null });
    this.setQueue.push({ path, value });
    this.pump();
    this.host.changed();
  }

  /** 一次只发一个 `set`：回复里没有路径，靠顺序对应。 */
  private pump(): void {
    if (this.setActive !== null) return;
    const next = this.setQueue.shift();
    if (!next) return;
    if (!this.host.connected()) {
      this.saves.set(next.path, { saving: false, error: NOT_CONNECTED });
      this.pump();
      return;
    }
    this.setActive = next.path;
    this.transmit("set", setBody(next.path, next.value), (reason) => this.finishSet(reason));
  }

  private finishSet(error: string | null): void {
    const path = this.setActive;
    if (path === null) return;
    this.setActive = null;
    this.saves.set(path, { saving: false, error });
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

  // ---- 对话里手动指定的执行器 ----

  sessionChoice(id: string): SessionState {
    return this.sessions.get(id) ?? { value: null, loaded: false, loading: false, saving: false, error: null };
  }

  private patchSession(id: string, patch: Partial<SessionState>): void {
    this.sessions.set(id, { ...this.sessionChoice(id), ...patch });
  }

  loadSession(id: string): void {
    if (this.unsupported || this.sessionChoice(id).loading) return;
    if (!this.host.connected()) {
      this.patchSession(id, { error: NOT_CONNECTED });
      this.host.changed();
      return;
    }
    this.patchSession(id, { loading: true, error: null });
    this.transmit("session-get", sessionGetBody(id), (reason) => this.patchSession(id, { loading: false, error: reason }));
    this.host.changed();
  }

  /** 指定（`value`）或取消指定（`null`）这个对话用的执行器。 */
  setSession(id: string, value: SessionChoice | null): void {
    if (this.unsupported) return;
    if (!this.host.connected()) {
      this.patchSession(id, { error: NOT_CONNECTED });
      this.host.changed();
      return;
    }
    // 马上显示新的（下拉框不跳回去）；失败时退回改之前的。
    const state = this.sessionChoice(id);
    if (!this.sessionBefore.has(id)) this.sessionBefore.set(id, state.value);
    this.patchSession(id, { saving: true, error: null, value });
    this.transmit("session-set", sessionSetBody(id, value), (reason) => this.failSession(id, reason));
    this.host.changed();
  }

  // ---- 来自 store.ts ----

  /** `agents` 事件。 */
  onEvent(event: Extract<UiEvent, { type: "agents" }>): void {
    const { op, json, error } = event;
    switch (op) {
      case "list":
        this.finishRead("list", json, error, parseAgentList);
        break;
      case "log":
        this.finishRead("log", json, error, parseLog);
        break;
      case "queue":
        this.finishRead("queue", json, error, parseQueue);
        break;
      case "set": {
        const parsed = this.reply(json, error, parseAgentList);
        if (parsed.error === null) this.list = { data: parsed.value, loading: this.list.loading, error: null };
        this.finishSet(parsed.error);
        break;
      }
      case "session-get":
      case "session-set":
        this.finishSession(op, json, error);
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
  }

  private finishSession(op: "session-get" | "session-set", json: string | null, error: string | null): void {
    const busy = op === "session-get" ? "loading" : "saving";
    const patch = (id: string, extra: Partial<SessionState>) => this.patchSession(id, { ...extra, [busy]: false });
    const parsed = this.reply(json, error, parseSessionReply);
    if (parsed.error === null) {
      if (op === "session-set") this.sessionBefore.delete(parsed.value.session);
      patch(parsed.value.session, { value: parsed.value.value, loaded: true, error: null });
      return;
    }
    // 出错的回复没有 `session`：这个 op 所有在等的请求都报错。
    for (const [id, state] of this.sessions) {
      if (!state[busy]) continue;
      if (op === "session-set") this.failSession(id, parsed.error);
      else patch(id, { error: parsed.error });
    }
  }

  /** 保存指定失败：退回改之前的值，记下原因。 */
  private failSession(id: string, reason: string): void {
    const before = this.sessionBefore.has(id) ? this.sessionBefore.get(id)! : this.sessionChoice(id).value;
    this.sessionBefore.delete(id);
    this.patchSession(id, { saving: false, error: reason, value: before });
  }

  /** 旧 hubd 的报错（`store.ts` 在通用错误处理之前问一次）；是就地处理掉，返回 true。 */
  onUnsupported(message: string): boolean {
    if (!isAgentsUnsupported(message)) return false;
    this.unsupported = true;
    this.failAll(OLD_HUBD);
    return true;
  }

  /** 连上了（含重连）：旧 hubd 可能升级过，再试；配置页开着就重新读。 */
  connected(): void {
    this.unsupported = false;
    if (this.open) this.refresh();
  }

  /** 断线：在等的请求都不会有回复了。 */
  disconnected(): void {
    this.failAll(DISCONNECTED);
  }

  private failAll(reason: string): void {
    for (const op of ["list", "log", "queue"] as const) this.failRead(op, reason);
    this.setQueue = [];
    for (const [path, state] of this.saves) if (state.saving) this.saves.set(path, { saving: false, error: reason });
    this.setActive = null;
    for (const [id, state] of this.sessions) {
      if (state.saving) this.failSession(id, reason);
      if (state.loading) this.patchSession(id, { loading: false, error: reason });
    }
  }
}
