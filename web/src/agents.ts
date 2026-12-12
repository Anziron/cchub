/**
 * 设备 / 智能体登记表的配置页：纯逻辑。hubd 把 `{ type: "agents", op, body }` 原样交给服务器上的 `cc-agents hub <op>`，
 * 回来的是一行 JSON；这里负责解析和校验（不合格返回错误文字，不抛异常）、显示用的文字（含数字卡片）、按设备分组、
 * 派活记录按天分组和按状态筛选、组请求体。
 * 状态在 `agentsStore.ts`；组件在 `AgentsPane.tsx`（左栏、总览）、`AgentDetail.tsx`（执行器）、`AgentsLog.tsx`（记录）、`AgentsParts.tsx`（零件）。
 */

/** `cc-agents hub` 输出里的 `version`；不认识的版本界面提示“版本不匹配”。 */
export const AGENTS_VERSION = 1;

/** 解析结果：成功带 `value`，失败带说明原因的 `error`。 */
export type Parsed<T> = { value: T; error: null } | { value: null; error: string };

export const VERSION_MISMATCH = "服务器上的 cc-agents 和桌面端版本不匹配";
/** 旧 hubd 不认识 `agents` 请求时界面显示的话。 */
export const OLD_HUBD = "服务器版本较旧，升级 hubd 后可用";
/** 每天上限的范围、说明的最大字数（和 cc-agents 的校验一致，界面先拦一次）。 */
export const DAILY_CAP_MAX = 1000;
export const NOTES_MAX = 2000;

export interface AgentModel {
  id: string;
  notes: string;
}

export interface AgentStats {
  total: number;
  done: number;
  failed: number;
  review_pass: number;
  review_fail: number;
}

export interface AgentInfo {
  /** `<设备>/<种类>`，改配置时的路径用它。 */
  key: string;
  device: string;
  exec: string;
  enabled: boolean;
  /** 空串：用设备上的默认。 */
  model: string;
  effort: string;
  efforts: string[];
  models: AgentModel[];
  notes: string;
  /** 公开仓库用的临时目录；空串表示没配。 */
  scratch: string;
  /** true 在线、false 离线、null 查不到。 */
  online: boolean | null;
  /** `已登录` / `未登录` / `未安装` / `没检测过`。 */
  login: string;
  stats: AgentStats;
}

export interface AgentSettings {
  auto: boolean;
  daily_cap: number;
  tz: string;
  gate_model: string;
  /** 登记表读不出时的原因。 */
  broken?: string;
}

export interface AgentList {
  settings: AgentSettings;
  used_today: number;
  agents: AgentInfo[];
}

export interface LogRecord {
  id: string;
  agent: string;
  at: string;
  updated?: string;
  status?: string;
  mode?: string;
  task_type?: string;
  task?: string;
  project?: string;
  model?: string;
  effort?: string;
  duration_s?: number;
  cost_usd?: number;
  summary?: string;
  review?: string;
  review_note?: string;
  origin?: string;
  session?: string;
  queued?: boolean;
  expires?: string;
}

export interface QueueItem {
  id: string;
  agent: string;
  device?: string;
  exec?: string;
  mode?: string;
  title?: string;
  origin?: string;
  session?: string;
  at?: string;
  expires?: string;
  online?: boolean | null;
  expired?: boolean;
}

/** 对话里手动指定的执行器（输入框「协同」面板用）。 */
export interface SessionChoice {
  exec: string;
  model: string;
  effort: string;
  fast: boolean;
}

export interface SessionReply {
  session: string;
  value: SessionChoice | null;
}

/** 配置页里选中的一项：自动指派、派活记录，或某个执行器的 `key`。 */
export type AgentSel = "auto" | "log" | (string & {});

// ---- 解析 ----

class Bad extends Error {}

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

function object(x: unknown, what: string): Obj {
  if (!isObj(x)) throw new Bad(`${what}的格式不对`);
  return x;
}

function field(o: Obj, key: string, what: string, test: (x: unknown) => boolean, kind: string): unknown {
  const x = o[key];
  if (!test(x)) throw new Bad(`${what}的 ${key} 不是${kind}`);
  return x;
}

const isStr = (x: unknown) => typeof x === "string";
const isNum = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const isBool = (x: unknown) => typeof x === "boolean";

const str = (o: Obj, key: string, what: string) => field(o, key, what, isStr, "字符串") as string;
const num = (o: Obj, key: string, what: string) => field(o, key, what, isNum, "数字") as number;
const bool = (o: Obj, key: string, what: string) => field(o, key, what, isBool, "布尔值") as boolean;

/** 可以没有（或 null）的字段：有就必须是对的类型。 */
function optional<T>(o: Obj, key: string, what: string, test: (x: unknown) => boolean, kind: string): T | undefined {
  const x = o[key];
  if (x === undefined || x === null) return undefined;
  if (!test(x)) throw new Bad(`${what}的 ${key} 不是${kind}`);
  return x as T;
}

const strings = (o: Obj, key: string, what: string): string[] => {
  const x = o[key];
  if (!Array.isArray(x) || !x.every(isStr)) throw new Bad(`${what}的 ${key} 不是字符串列表`);
  return x as string[];
};

function list(o: Obj, key: string, what: string): unknown[] {
  const x = o[key];
  if (!Array.isArray(x)) throw new Bad(`${what}的 ${key} 不是列表`);
  return x;
}

/** 读一行 JSON 并检查版本；`run` 里抛 `Bad` 就变成错误文字。 */
function parse<T>(text: string, what: string, run: (o: Obj) => T): Parsed<T> {
  try {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { value: null, error: `${what}的内容不是 JSON，服务器上的 cc-agents 可能和桌面端版本不匹配` };
    }
    const o = object(json, what);
    if (o.version !== AGENTS_VERSION) return { value: null, error: VERSION_MISMATCH };
    return { value: run(o), error: null };
  } catch (error) {
    if (error instanceof Bad) return { value: null, error: error.message };
    throw error;
  }
}

function agent(x: unknown): AgentInfo {
  const o = object(x, "执行器");
  const key = str(o, "key", "执行器");
  const what = `执行器 ${key}`;
  const online = o.online;
  if (online !== null && online !== undefined && typeof online !== "boolean") throw new Bad(`${what}的 online 不是布尔值或空`);
  const stats = o.stats === undefined ? {} : object(o.stats, `${what}的成绩`);
  const count = (name: string) => optional<number>(stats, name, `${what}的成绩`, isNum, "数字") ?? 0;
  return {
    key,
    device: str(o, "device", what),
    exec: str(o, "exec", what),
    enabled: bool(o, "enabled", what),
    model: optional<string>(o, "model", what, isStr, "字符串") ?? "",
    effort: optional<string>(o, "effort", what, isStr, "字符串") ?? "",
    efforts: o.efforts === undefined ? [] : strings(o, "efforts", what),
    models: o.models === undefined ? [] : list(o, "models", what).map((m) => {
      const mo = object(m, `${what}的模型`);
      return { id: str(mo, "id", `${what}的模型`), notes: optional<string>(mo, "notes", `${what}的模型`, isStr, "字符串") ?? "" };
    }),
    notes: optional<string>(o, "notes", what, isStr, "字符串") ?? "",
    scratch: optional<string>(o, "scratch", what, isStr, "字符串") ?? "",
    online: typeof online === "boolean" ? online : null,
    login: optional<string>(o, "login", what, isStr, "字符串") ?? "没检测过",
    stats: { total: count("total"), done: count("done"), failed: count("failed"), review_pass: count("review_pass"), review_fail: count("review_fail") },
  };
}

/** `list` 和 `set` 的回复：整份登记表。 */
export function parseAgentList(text: string): Parsed<AgentList> {
  return parse(text, "登记表", (o) => {
    const s = object(o.settings, "登记表的 settings");
    return {
      settings: {
        auto: bool(s, "auto", "settings"),
        daily_cap: num(s, "daily_cap", "settings"),
        tz: optional<string>(s, "tz", "settings", isStr, "字符串") ?? "",
        gate_model: optional<string>(s, "gate_model", "settings", isStr, "字符串") ?? "",
        broken: optional<string>(s, "broken", "settings", isStr, "字符串"),
      },
      used_today: optional<number>(o, "used_today", "登记表", isNum, "数字") ?? 0,
      agents: list(o, "agents", "登记表").map(agent),
    };
  });
}

function record(x: unknown): LogRecord {
  const o = object(x, "派活记录");
  const what = `派活记录 ${typeof o.id === "string" ? o.id : ""}`.trim();
  const s = (key: string) => optional<string>(o, key, what, isStr, "字符串");
  const n = (key: string) => optional<number>(o, key, what, isNum, "数字");
  return {
    id: str(o, "id", what),
    agent: str(o, "agent", what),
    at: str(o, "at", what),
    updated: s("updated"),
    status: s("status"),
    mode: s("mode"),
    task_type: s("task_type"),
    task: s("task"),
    project: s("project"),
    model: s("model"),
    effort: s("effort"),
    duration_s: n("duration_s"),
    cost_usd: n("cost_usd"),
    summary: s("summary"),
    review: s("review"),
    review_note: s("review_note"),
    origin: s("origin"),
    session: s("session"),
    queued: optional<boolean>(o, "queued", what, isBool, "布尔值"),
    expires: s("expires"),
  };
}

/** `log`：新的在前。 */
export function parseLog(text: string): Parsed<LogRecord[]> {
  return parse(text, "派活记录", (o) => list(o, "records", "派活记录").map(record));
}

/** `queue`：设备离线时排着的活。 */
export function parseQueue(text: string): Parsed<QueueItem[]> {
  return parse(text, "排队列表", (o) =>
    list(o, "items", "排队列表").map((x) => {
      const q = object(x, "排队项");
      const what = `排队项 ${typeof q.id === "string" ? q.id : ""}`.trim();
      const s = (key: string) => optional<string>(q, key, what, isStr, "字符串");
      return {
        id: str(q, "id", what),
        agent: str(q, "agent", what),
        device: s("device"),
        exec: s("exec"),
        mode: s("mode"),
        title: s("title"),
        origin: s("origin"),
        session: s("session"),
        at: s("at"),
        expires: s("expires"),
        online: optional<boolean>(q, "online", what, isBool, "布尔值"),
        expired: optional<boolean>(q, "expired", what, isBool, "布尔值"),
      };
    }),
  );
}

/** `session-get` / `session-set` 的回复。 */
export function parseSessionReply(text: string): Parsed<SessionReply> {
  return parse(text, "对话的执行器指定", (o) => {
    const session = str(o, "session", "对话的执行器指定");
    const v = o.value;
    if (v === null || v === undefined) return { session, value: null };
    const c = object(v, "对话的执行器指定");
    return {
      session,
      value: {
        exec: str(c, "exec", "对话的执行器指定"),
        model: optional<string>(c, "model", "对话的执行器指定", isStr, "字符串") ?? "",
        effort: optional<string>(c, "effort", "对话的执行器指定", isStr, "字符串") ?? "",
        fast: optional<boolean>(c, "fast", "对话的执行器指定", isBool, "布尔值") ?? false,
      },
    };
  });
}

/** 旧 hubd 不认识 `agents` 请求时回的报错（见 ws.rs 的 `serve`、model.ts 的 `serverErrorText`）。 */
export function isAgentsUnsupported(message: string): boolean {
  return message.startsWith("无法解析消息：unknown variant `agents`");
}

// ---- 请求体 ----

/** `set` 能改的路径。 */
export const settingPath = (name: "auto" | "daily_cap") => `settings.${name}`;
export const agentPath = (key: string, name: "enabled" | "notes" | "model" | "effort") => `agents.${key}.${name}`;

export const setBody = (path: string, value: unknown) => JSON.stringify({ path, value });
export const sessionGetBody = (session: string) => JSON.stringify({ session });
export const sessionSetBody = (session: string, value: SessionChoice | null) => JSON.stringify({ session, value });

// ---- 校验 ----

/** 每天上限的输入：0～1000 的整数。 */
export function parseDailyCap(text: string): Parsed<number> {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return { value: null, error: `每天上限要填 0 到 ${DAILY_CAP_MAX} 的整数` };
  const n = Number(t);
  if (n > DAILY_CAP_MAX) return { value: null, error: `每天上限最大 ${DAILY_CAP_MAX}` };
  return { value: n, error: null };
}

/** 说明的字数（按字，不是字节）。 */
export const notesLength = (text: string): number => [...text].length;

/** 说明太长时的提示；合格返回 null。 */
export function notesProblem(text: string): string | null {
  const n = notesLength(text);
  return n > NOTES_MAX ? `说明最多 ${NOTES_MAX} 字，现在 ${n} 字` : null;
}

// ---- 显示文字 ----

export type Tone = "ok" | "bad" | "wait" | "busy" | "muted";

const STATUS: Record<string, [string, Tone]> = {
  started: ["进行中", "busy"],
  queued: ["排队中", "wait"],
  done: ["完成", "ok"],
  failed: ["失败", "bad"],
  expired: ["已过期", "muted"],
  cancelled: ["已撤销", "muted"],
};

export const statusText = (status?: string): string => (status ? STATUS[status]?.[0] ?? status : "未知");
export const statusTone = (status?: string): Tone => (status ? STATUS[status]?.[1] ?? "muted" : "muted");

/** 来源：会话里派的，或 bot 的例行任务（`bot:<bot>/<例行任务>`）。 */
export function originText(origin?: string): string {
  if (!origin) return "";
  if (origin === "cc-exec") return "会话里派的";
  const bot = /^bot:([^/]*)\/?(.*)$/.exec(origin);
  if (bot) return bot[2] ? `bot ${bot[1]} · ${bot[2]}` : `bot ${bot[1]}`;
  return origin;
}

const MODE: Record<string, string> = { ro: "只读", rw: "改代码", w: "改代码" };
export const modeText = (mode?: string): string => (mode ? MODE[mode] ?? mode : "");

export function reviewText(review?: string): string {
  if (review === "pass") return "审查通过";
  if (review === "fail") return "审查不通过";
  return "";
}

export const reviewTone = (review?: string): Tone => (review === "pass" ? "ok" : review === "fail" ? "bad" : "muted");

/** 派活耗时：41 秒、2 分 5 秒、1 小时 1 分。 */
export function durationText(seconds?: number): string {
  if (seconds === undefined) return "";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s / 60} 分`;
  const m = Math.floor(s / 60) % 60;
  return m ? `${Math.floor(s / 3600)} 小时 ${m} 分` : `${Math.floor(s / 3600)} 小时`;
}

/** 费用（美元）：不到 1 分钱写 <$0.01。 */
export function costText(usd?: number): string {
  if (usd === undefined) return "";
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

const two = (n: number) => String(n).padStart(2, "0");

/** 时间（本地时区）：今天只写时分，昨天写“昨天 时分”，其余写“月-日 时分”，跨年带年份；读不懂就原样返回。 */
export function whenText(iso: string | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(today) - day(d)) / 86_400_000);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (diff === 0) return `今天 ${clock}`;
  if (diff === 1) return `昨天 ${clock}`;
  const date = `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return d.getFullYear() === today.getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}-${date} ${clock}`;
}

/** 只写时分（按天分组的记录行用）；读不懂写空。 */
export function clockText(iso: string | undefined): string {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime()) ? "" : `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 按天分组（本地时区）：今天、昨天、本年写“月-日”、跨年带年份；保持原来的顺序（新的在前），时间读不懂的放最后。 */
export function dayGroups<T extends { at: string }>(records: T[], now: number = Date.now()): { label: string; records: T[] }[] {
  const groups = new Map<string, T[]>();
  const unknown: T[] = [];
  for (const r of records) {
    if (!clockText(r.at)) {
      unknown.push(r);
      continue;
    }
    const label = whenText(r.at, now);
    const day = label.slice(0, label.lastIndexOf(" "));
    groups.set(day, [...(groups.get(day) ?? []), r]);
  }
  const out = [...groups.entries()].map(([label, items]) => ({ label, records: items }));
  return unknown.length ? [...out, { label: "时间不明", records: unknown }] : out;
}

/** 排队的活：作废时间（已过就写已作废）。 */
export function expiryText(item: Pick<QueueItem, "expires" | "expired">, now: number = Date.now()): string {
  if (item.expired) return "已作废";
  return item.expires ? `${whenText(item.expires, now)} 作废` : "";
}

/** 数字卡片：一个数、它的名字，可带小字（占比、说明）和颜色。 */
export interface StatTile {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
}

const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

/** 近 30 天的派活成绩：派活、完成（占比）、失败（有就标红）、审查通过（审过的里通过几个）。 */
export function statTiles(s: AgentStats): StatTile[] {
  const reviewed = s.review_pass + s.review_fail;
  return [
    { label: "派活", value: String(s.total) },
    { label: "完成", value: String(s.done), ...(s.total ? { hint: percent(s.done, s.total) } : {}) },
    { label: "失败", value: String(s.failed), ...(s.failed ? { tone: "bad" as const } : {}) },
    reviewed ? { label: "审查通过", value: `${s.review_pass} / ${reviewed}`, hint: percent(s.review_pass, reviewed) } : { label: "审查通过", value: "—", hint: "没审查过" },
  ];
}

/** 今天自动派的进度（0～1）：超过上限算满；上限是 0 时用过就是满的。 */
export function usageRatio(used: number, cap: number): number {
  if (cap <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, used / cap);
}

/** 执行器的默认模型和强度，一行字（左栏、总览）：都没设写“设备上的默认”。 */
export function defaultsText(a: Pick<AgentInfo, "model" | "effort">): string {
  if (!a.model && !a.effort) return defaultChoice("");
  return a.effort ? `${a.model || "默认模型"} · ${a.effort}` : a.model;
}

/** 在线状态的文字和样式（`.dot` 的类名）。 */
export function onlineView(online: boolean | null): { text: string; dot: "online" | "offline" | "" } {
  if (online === true) return { text: "在线", dot: "online" };
  if (online === false) return { text: "离线", dot: "offline" };
  return { text: "不知道", dot: "" };
}

/** 执行器行上要看得出来的状态：停用、未登录、未安装。 */
export function agentFlags(a: Pick<AgentInfo, "enabled" | "login">): { text: string; tone: Tone }[] {
  const flags: { text: string; tone: Tone }[] = [];
  if (!a.enabled) flags.push({ text: "已停用", tone: "muted" });
  if (a.login === "未登录") flags.push({ text: "未登录", tone: "bad" });
  else if (a.login === "未安装") flags.push({ text: "未安装", tone: "bad" });
  return flags;
}

/** 设备上的默认模型 / 强度的显示名。 */
export const defaultChoice = (value: string): string => value || "设备上的默认";

/** 一个任务的标题：任务单第一行，没有就用 id。 */
export const taskTitle = (r: Pick<LogRecord, "task" | "id">): string => r.task?.split("\n")[0]?.trim() || r.id;

// ---- 分组和筛选 ----

export interface DeviceGroup {
  device: string;
  agents: AgentInfo[];
  /** 设备在线状态：执行器里有一个在线就算在线，全是离线算离线，其余不知道。 */
  online: boolean | null;
}

/** 按设备分组：设备按名字排序，组内按种类排序。 */
export function groupByDevice(agents: AgentInfo[]): DeviceGroup[] {
  const groups = new Map<string, AgentInfo[]>();
  for (const a of agents) groups.set(a.device, [...(groups.get(a.device) ?? []), a]);
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([device, items]) => {
      const sorted = [...items].sort((a, b) => a.exec.localeCompare(b.exec));
      const online = sorted.some((a) => a.online === true) ? true : sorted.every((a) => a.online === false) ? false : null;
      return { device, agents: sorted, online };
    });
}

/** 派活记录的筛选：全部、进行中、排队、完成、失败，其余（过期、撤销、不认识的）算“其他”。 */
export type RecordFilter = "all" | "started" | "queued" | "done" | "failed" | "other";

const FILTERS: [RecordFilter, string][] = [["all", "全部"], ["started", "进行中"], ["queued", "排队"], ["done", "完成"], ["failed", "失败"], ["other", "其他"]];

const filterOf = (status?: string): RecordFilter =>
  status === "started" || status === "queued" || status === "done" || status === "failed" ? status : "other";

export function filterRecords<T extends Pick<LogRecord, "status">>(records: T[], filter: RecordFilter): T[] {
  return filter === "all" ? records : records.filter((r) => filterOf(r.status) === filter);
}

/** 筛选按钮：“全部”总在，其余只列有记录的，带个数。 */
export function recordFilters(records: Pick<LogRecord, "status">[]): { key: RecordFilter; label: string; count: number }[] {
  return FILTERS.map(([key, label]) => ({ key, label, count: filterRecords(records, key).length })).filter((f) => f.key === "all" || f.count > 0);
}

/** 某个执行器最近的派活（`log` 里新的在前，保持顺序）。 */
export const recordsOf = (records: LogRecord[], key: string, limit = 10): LogRecord[] => records.filter((r) => r.agent === key).slice(0, limit);

/** 当前选中项还在不在（登记表变了，选中的执行器可能没了）：没了回到自动指派。 */
export function validSel(sel: AgentSel, agents: AgentInfo[]): AgentSel {
  return sel === "auto" || sel === "log" || agents.some((a) => a.key === sel) ? sel : "auto";
}

/** 模型下拉的选项：设备上的默认（空串）+ `models`；当前值不在列表里也要能看到。 */
export function modelOptions(a: Pick<AgentInfo, "models" | "model">): { value: string; label: string; hint?: string }[] {
  const options = [{ value: "", label: defaultChoice("") }, ...a.models.map((m) => ({ value: m.id, label: m.id, hint: m.notes || undefined }))];
  if (a.model && !a.models.some((m) => m.id === a.model)) options.push({ value: a.model, label: a.model });
  return options;
}

export function effortOptions(a: Pick<AgentInfo, "efforts" | "effort">): { value: string; label: string }[] {
  const options = [{ value: "", label: defaultChoice("") }, ...a.efforts.map((e) => ({ value: e, label: e }))];
  if (a.effort && !a.efforts.includes(a.effort)) options.push({ value: a.effort, label: a.effort });
  return options;
}
