/**
 * 设备 / 智能体登记表的配置页：纯逻辑。hubd 把 `{ type: "agents", op, body }` 原样交给服务器上的 `cc-agents hub <op>`，
 * 回来的是一行 JSON；这里负责解析和校验（不合格返回错误文字，不抛异常）、显示用的文字、按设备分组、
 * 派活记录按天分组和按状态筛选、组请求体。
 * 总览和详情第一层的一句话在 `agentsBrief.ts`，托管的显示规则在 `managed.ts`。
 * 状态在 `agentsStore.ts`；组件在 `AgentsPane.tsx`（左栏、总览）、`AgentDetail.tsx`（智能体）、`AgentsLog.tsx`（记录）、`AgentsParts.tsx`（零件）。
 */

/** `cc-agents hub` 输出里的 `version`；不认识的版本界面提示“版本不匹配”。 */
export const AGENTS_VERSION = 1;

/** 解析结果：成功带 `value`，失败带说明原因的 `error`。 */
export type Parsed<T> = { value: T; error: null } | { value: null; error: string };

export const VERSION_MISMATCH = "服务器上的 cc-agents 和桌面端版本不匹配";
/** 旧 hubd 不认识 `agents` 请求时界面显示的话。 */
export const OLD_HUBD = "服务器版本较旧，升级 hubd 后可用";

export interface AgentModel {
  id: string;
  /** 中文说明（手写的，托管同步时保留）。 */
  notes: string;
  /** 官方的显示名和说明（托管按官方清单同步，原文照录）；没有是空串。 */
  name: string;
  desc: string;
  /** 这个模型支持的强度；空表示不知道。 */
  efforts: string[];
  /** API key 接中转的：中转有没有这个模型；不适用是 null。 */
  relay: boolean | null;
}

/** 一个额度窗口：用了百分之几（0～100）、窗口多长（分钟）、几点恢复（ISO，可能没有）。 */
export interface QuotaWindow {
  name: string;
  used: number;
  minutes: number | null;
  resets_at: string | null;
}

export interface Quota {
  /** 后台说这个账号现在还能不能用（false 不能用）；没说是 null。 */
  allowed: boolean | null;
  plan: string;
  windows: QuotaWindow[];
  /** 什么时候读的；超过 2 小时没更新就当读不到（见 managed.ts）。 */
  checked_at: string;
}

/** 托管探测到的（`observed.json`，额度 30 分钟一变，不进改动记录）。 */
export interface Observed {
  installed: boolean;
  version: string;
  /** `account`（账号登录）/ `apikey` / `none`。 */
  login: string;
  plan: string;
  /** API key 接的中转在设备配置里的名字。 */
  provider: string;
  device_model: string;
  device_effort: string;
  /** npm 全局装的是 `npm`（托管自动升级只管这种）。 */
  install: string;
  quota: Quota | null;
  quota_error: string;
  relay_error: string;
  /** 上次探测失败的原因。 */
  error: string;
  probed_at: string;
  models_at: string;
}

/** 正在生效的暂停：探测定的（登录失效 login、找不到 missing）、连续失败 failures、正在升级 upgrade（中枢暂停一种的 exec 12-15 随 cursor 去掉了）。 */
export interface Pause {
  kind: string;
  reason: string;
  at: string;
  /** 到期自动解除的时间；没有表示要等情况变了才解除。 */
  until: string | null;
}

export interface AgentStats {
  total: number;
  done: number;
  failed: number;
  review_pass: number;
  review_fail: number;
}

/** 它能做的一件事和一句说明（“改代码：改完由 Claude 检查一遍”），文字由服务器给（`cc_policy.can`）。 */
export interface CanItem {
  text: string;
  note: string;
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
  /** `已登录` / `已登录（API key）` / `未登录` / `未安装` / `没检测过`。 */
  login: string;
  stats: AgentStats;
  /** 手动改过、托管不再动的字段（`cc-agents unlock` 交回托管）。 */
  locked: string[];
  /** 登记表记的版本（托管自动升级的 ChatGPT 有）；空串看 `observed.version`。 */
  version: string;
  /** `subscription`（账号登录）/ `metered`（API key，按量计费）/ null 不知道。 */
  billing: string | null;
  pause: Pause | null;
  observed: Observed | null;
  /** 能不能讨论（`cc-exec ask`）。 */
  talk: boolean;
  /** 权限档（设备页「权限」，12-16）：`research` 查资料 / `read` 只读 / `write` 可改（没设过的默认）/ `full` 完全放开。 */
  tier: string;
  /** 公司项目（git 远端不是你自己的 GitHub）放不放行：放行了「协同」自动派活才会挑它，点名的照常派。 */
  company: boolean;
  /** 接不接派活：设备上只有 ChatGPT，服务器上的都接；权限档是查资料的谁都不接（只讨论）。 */
  works: boolean;
  /** 能不能从服务器上移除（服务器上的为真；旧服务器没有这个字段，是假）。 */
  removable: boolean;
  /** 擅长什么（不带“擅长”二字）。智能体页的这几样 12-22 起服务器给，旧服务器没有。 */
  about: string;
  /** 直接做 / 先问你 / 不做；旧服务器没给是 null，智能体页只显示头像区。 */
  can: Record<"go" | "ask" | "no", CanItem[]> | null;
  /** 记忆，新的在前：你交代的（`user`），或 Claude 审查它干的活时记下的（`review`）。 */
  memory: { text: string; from: string }[];
  /** 和刚装好时不一样的几项，最近改的在前：现在怎样、原来怎样。 */
  adjusted: { text: string; was: string }[];
  /** 自检没过的原因；没有是空串。 */
  problem: string;
}

/** 托管探测到的设备上的执行器（登记了没有）。 */
export interface FoundAgent {
  exec: string;
  installed: boolean | null;
  version: string;
  login: string;
  registered: boolean;
}

/** 设备：在线、上次探测的时间和失败原因。中枢自己叫 `server`。 */
export interface DeviceInfo {
  name: string;
  os: string;
  online: boolean | null;
  probed_at: string;
  error: string;
  found: FoundAgent[];
}

export interface AgentSettings {
  auto: boolean;
  tz: string;
  gate_model: string;
  /** 登记表读不出时的原因。 */
  broken?: string;
}

export interface AgentList {
  settings: AgentSettings;
  agents: AgentInfo[];
  /** 旧 cc-agents 没有，是空列表。 */
  devices: DeviceInfo[];
  /** 叫法（12-17 起服务器给，正本在服务器 lib/cc_names.py）；旧服务器没有，是空对象，界面用内置的。 */
  names: Record<string, AgentName>;
  /** “派活规矩”的说明（12-17 起服务器给，文字只在服务器 lib/cc_policy.py 写一份）；旧服务器没有，是空列表。 */
  rules: RuleText[];
  /** 正在添加的（12-21 起服务器给）；旧服务器没有，是空列表。界面用 `AgentsStore.adding`，它还算上刚点了的那一个。 */
  adding: AddingItem[];
  /** 添加菜单：能装在哪、那里还能加哪几家；旧服务器没给是 null（界面不显示“添加智能体”）。 */
  places: AddPlace[] | null;
}

/**
 * 正在添加的一家：`key` 是 `<设备>/<种类>`，`step` 是走到哪一步（install、login、check、done，服务器的 cc_agents_adding.py），
 * `session` 是添加它的对话（可能是空串），`started` 是 ISO 时间。
 */
export interface AddingItem {
  key: string;
  shown: string;
  session: string;
  started: string;
  step: string;
}

/** 能装的一处：`device` 是 `server` 或电脑名，`online` 为 null 是不知道；`kinds` 不含已经有的、正在加的。 */
export interface AddPlace {
  device: string;
  online: boolean | null;
  kinds: AddableItem[];
}

/** 添加菜单里的一家：`ready` 为假时灰着，`note` 是名字下面的小字（为什么加不了、装在这里有什么不同）。 */
export interface AddableItem {
  kind: string;
  shown: string;
  ready: boolean;
  note: string;
}

/** 一种智能体的叫法：显示名和所有叫法（小写；钩子、@ 菜单都认）。 */
export interface AgentName {
  shown: string;
  aliases: string[];
}

/** “派活规矩”的一条：`key` 配图标，`tone` 是 `bad` 的标红。 */
export interface RuleText {
  key: string;
  title: string;
  text: string;
  tone: string;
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
  /** 讨论的编号（`cc-exec ask` 的记录才有），展开看原话用。 */
  talk?: string;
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

/**
 * 对话里的「协同」限制（输入框「协同」面板）：自动（Claude 自己挑，不存）、只用某一个（种类或 `<设备>/<种类>`；
 * 模型、强度只有 12-12 的旧 exe 会存，新界面不再选）、这个对话不找别的智能体。
 */
export type Collab = { mode: "auto" } | { mode: "none" } | { mode: "only"; agent: string; model: string; effort: string };

export const COLLAB_AUTO: Collab = { mode: "auto" };

export interface SessionReply {
  session: string;
  collab: Collab;
}

/** 这个对话里参与过的一个智能体：最新那条派活或讨论的状态、任务、类型，共几次。 */
export interface Participant {
  agent: string;
  exec: string;
  device: string;
  status: string;
  /** 在跑（开始了、没结束，3 小时内）。 */
  running: boolean;
  task: string;
  task_type: string;
  /** 讨论编号；不是讨论是空串。 */
  talk: string;
  at: string;
  updated: string;
  count: number;
}

export interface ParticipantsReply {
  session: string;
  collab: Collab;
  participants: Participant[];
}

/** 托管记录（登记表的改动记录）的一条：谁（`managed` 托管、`ui` cchub 里、`cli` 命令行、`device` 设备上换的）、为什么。 */
export interface Change {
  /** 早期的记录没有编号（不能撤销）。 */
  id: string;
  at: string;
  path: string;
  old: unknown;
  new: unknown;
  by: string;
  source: string;
  reason: string;
  /** 这一条是撤销，撤的是哪条。 */
  undo: string;
  /** 在对话里改回上一次的（“刚才那个不要了”），抵掉的是哪条。 */
  revert: string;
  /** 在哪个 cchub 对话里改的，和当时你说的话；不是对话里改的是空串。 */
  session: string;
  why: string;
}

export interface TalkAnswer {
  agent: string;
  /** 这家这一轮的派活编号（`<讨论编号>-<轮>-<序号>`）。 */
  record: string;
  status: string;
  model: string;
  effort: string;
  text: string;
  error: string;
  duration_s: number | undefined;
  at: string;
}

export interface TalkRound {
  round: number;
  at: string;
  question: string;
  /** 这一轮问了谁；还没答完的不在 answers 里。 */
  agents: string[];
  answers: TalkAnswer[];
}

/** 一场讨论（`cc-exec ask`）的原话，追问是后面的轮。 */
export interface Talk {
  id: string;
  session: string;
  rounds: TalkRound[];
}

/**
 * 一条待批准（12-16，`cc-agents approvals`）：服务器上的智能体干活时拿不准的事，等你在对话里（或 bot「派活」对话里）点；
 * 10 分钟没人点算过期（按拒绝）。先点的算数。
 */
export interface Approval {
  id: string;
  created: string;
  expires: string;
  /** `pending` 等你点 / `allowed` / `denied` / `expired`（没人点）。 */
  status: string;
  /** `<设备>/<种类>`（服务器上的是 `server/<种类>`）。 */
  agent: string;
  /** 哪次派活（派活编号）。 */
  run: string;
  /** cchub 的会话；不是对话里派的是空串。 */
  session: string;
  project: string;
  /** 在哪儿做：`device` 项目那台电脑上（经 pcrun），`box` 服务器的沙箱里。 */
  where: string;
  /** 要做什么（命令原文等）。 */
  what: string;
  /** 把关为什么拿不准。 */
  why: string;
  category: string;
  /** 谁定的：`ui` 你在 cchub 里、`bot` 在「派活」对话里、`cli` 命令行、`timeout` 没人点；还没定是空串。 */
  by: string;
  decided_at: string;
}

/** 配置页里选中的一项：总览（`auto`）、派活记录、托管记录，或某个执行器的 `key`。 */
export type AgentSel = "auto" | "log" | "changes" | (string & {});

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
/** `versionOptional`：回复可以不带 `version`（`hub decide` 回的就是那一条记录），带了就要对得上。 */
function parse<T>(text: string, what: string, run: (o: Obj) => T, versionOptional = false): Parsed<T> {
  try {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { value: null, error: `${what}的内容不是 JSON，服务器上的 cc-agents 可能和桌面端版本不匹配` };
    }
    const o = object(json, what);
    if (o.version !== AGENTS_VERSION && !(versionOptional && o.version === undefined)) return { value: null, error: VERSION_MISMATCH };
    return { value: run(o), error: null };
  } catch (error) {
    if (error instanceof Bad) return { value: null, error: error.message };
    throw error;
  }
}

/** 可以没有的字符串（null 也算没有），没有是空串。 */
const optionalText = (o: Obj, key: string, what: string): string => optional<string>(o, key, what, isStr, "字符串") ?? "";
/** 可以没有的布尔值，没有是 null。 */
const maybeBool = (o: Obj, key: string, what: string): boolean | null => optional<boolean>(o, key, what, isBool, "布尔值") ?? null;

function model(x: unknown, what: string): AgentModel {
  const o = object(x, what);
  return {
    id: str(o, "id", what),
    notes: optionalText(o, "notes", what),
    name: optionalText(o, "name", what),
    desc: optionalText(o, "desc", what),
    efforts: o.efforts === undefined || o.efforts === null ? [] : strings(o, "efforts", what),
    relay: maybeBool(o, "relay", what),
  };
}

function quota(x: unknown, what: string): Quota {
  const o = object(x, what);
  return {
    allowed: maybeBool(o, "allowed", what),
    plan: optionalText(o, "plan", what),
    checked_at: optionalText(o, "checked_at", what),
    windows: o.windows === undefined || o.windows === null ? [] : list(o, "windows", what).map((w) => {
      const wo = object(w, `${what}窗口`);
      return {
        name: str(wo, "name", `${what}窗口`),
        used: num(wo, "used", `${what}窗口`),
        minutes: optional<number>(wo, "minutes", `${what}窗口`, isNum, "数字") ?? null,
        resets_at: optional<string>(wo, "resets_at", `${what}窗口`, isStr, "字符串") ?? null,
      };
    }),
  };
}

function observed(x: unknown, what: string): Observed | null {
  if (x === undefined || x === null) return null;
  const o = object(x, what);
  return {
    installed: optional<boolean>(o, "installed", what, isBool, "布尔值") ?? true,
    version: optionalText(o, "version", what),
    login: optionalText(o, "login", what),
    plan: optionalText(o, "plan", what),
    provider: optionalText(o, "provider", what),
    device_model: optionalText(o, "device_model", what),
    device_effort: optionalText(o, "device_effort", what),
    install: optionalText(o, "install", what),
    quota: o.quota === undefined || o.quota === null ? null : quota(o.quota, `${what}的额度`),
    quota_error: optionalText(o, "quota_error", what),
    relay_error: optionalText(o, "relay_error", what),
    error: optionalText(o, "error", what),
    probed_at: optionalText(o, "probed_at", what),
    models_at: optionalText(o, "models_at", what),
  };
}

function pause(x: unknown, what: string): Pause | null {
  if (x === undefined || x === null) return null;
  const o = object(x, what);
  return { kind: str(o, "kind", what), reason: str(o, "reason", what), at: optionalText(o, "at", what), until: optional<string>(o, "until", what, isStr, "字符串") ?? null };
}

/** 可以没有的列表，没有是空的。 */
const maybeList = (o: Obj, key: string, what: string): unknown[] => (o[key] === undefined || o[key] === null ? [] : list(o, key, what));

/** 直接做 / 先问你 / 不做：服务器给三组，每组几件事。 */
function abilities(x: unknown, what: string): NonNullable<AgentInfo["can"]> {
  const can: NonNullable<AgentInfo["can"]> = { go: [], ask: [], no: [] };
  for (const g of list({ can: x }, "can", what)) {
    const group = object(g, `${what}能做的事`);
    const key = str(group, "key", `${what}能做的事`);
    if (key === "go" || key === "ask" || key === "no") can[key] = maybeList(group, "items", what).map((i) => {
      const item = object(i, `${what}能做的事`);
      return { text: str(item, "text", `${what}能做的事`), note: optionalText(item, "note", `${what}能做的事`) };
    });
  }
  return can;
}

function agent(x: unknown): AgentInfo {
  const o = object(x, "执行器");
  const key = str(o, "key", "执行器");
  const what = `执行器 ${key}`;
  const online = o.online;
  if (online !== null && online !== undefined && typeof online !== "boolean") throw new Bad(`${what}的 online 不是布尔值或空`);
  const stats = o.stats === undefined ? {} : object(o.stats, `${what}的成绩`);
  const count = (name: string) => optional<number>(stats, name, `${what}的成绩`, isNum, "数字") ?? 0;
  const device = str(o, "device", what);
  const exec = str(o, "exec", what);
  return {
    key,
    device,
    exec,
    enabled: bool(o, "enabled", what),
    model: optionalText(o, "model", what),
    effort: optionalText(o, "effort", what),
    efforts: o.efforts === undefined ? [] : strings(o, "efforts", what),
    models: o.models === undefined ? [] : list(o, "models", what).map((m) => model(m, `${what}的模型`)),
    notes: optionalText(o, "notes", what),
    scratch: optionalText(o, "scratch", what),
    online: typeof online === "boolean" ? online : null,
    login: optional<string>(o, "login", what, isStr, "字符串") ?? "没检测过",
    stats: { total: count("total"), done: count("done"), failed: count("failed"), review_pass: count("review_pass"), review_fail: count("review_fail") },
    locked: o.locked === undefined || o.locked === null ? [] : strings(o, "locked", what),
    version: optionalText(o, "version", what),
    billing: optional<string>(o, "billing", what, isStr, "字符串") ?? null,
    pause: pause(o.pause, `${what}的暂停`),
    observed: observed(o.observed, `${what}的探测`),
    talk: optional<boolean>(o, "talk", what, isBool, "布尔值") ?? false,
    // 权限档、公司项目、接不接派活照服务器给的读（12-16 起都给）；以前缺了照抄 cc-agents 的规矩补，12-18 删（规矩只写一处）
    tier: str(o, "tier", what),
    company: bool(o, "company", what),
    works: bool(o, "works", what),
    removable: optional<boolean>(o, "removable", what, isBool, "布尔值") ?? false,
    about: optionalText(o, "about", what),
    can: o.can === undefined || o.can === null ? null : abilities(o.can, what),
    memory: maybeList(o, "memory", what).map((m) => {
      const note = object(m, `${what}的记忆`);
      return { text: str(note, "text", `${what}的记忆`), from: optionalText(note, "from", `${what}的记忆`) };
    }),
    adjusted: maybeList(o, "adjusted", what).map((c) => {
      const row = object(c, `${what}的调整`);
      return { text: str(row, "text", `${what}的调整`), was: optionalText(row, "was", `${what}的调整`) };
    }),
    problem: optionalText(o, "problem", what),
  };
}

function device(x: unknown): DeviceInfo {
  const o = object(x, "设备");
  const name = str(o, "name", "设备");
  const what = `设备 ${name}`;
  return {
    name,
    os: optionalText(o, "os", what),
    online: maybeBool(o, "online", what),
    probed_at: optionalText(o, "probed_at", what),
    error: optionalText(o, "error", what),
    found: o.found === undefined || o.found === null ? [] : list(o, "found", what).map((f) => {
      const fo = object(f, `${what}探测到的执行器`);
      const fw = `${what}探测到的执行器`;
      return { exec: str(fo, "exec", fw), installed: maybeBool(fo, "installed", fw), version: optionalText(fo, "version", fw), login: optionalText(fo, "login", fw), registered: optional<boolean>(fo, "registered", fw, isBool, "布尔值") ?? false };
    }),
  };
}

/** `list` 和 `set` 的回复：整份登记表。 */
export function parseAgentList(text: string): Parsed<AgentList> {
  return parse(text, "登记表", (o) => {
    const s = object(o.settings, "登记表的 settings");
    return {
      settings: {
        // daily_cap、used_today 12-17 起不用了（每天上限删了）：服务器还给着、这里不读，等桌面端都换成新版服务器再停给
        auto: bool(s, "auto", "settings"),
        tz: optional<string>(s, "tz", "settings", isStr, "字符串") ?? "",
        gate_model: optional<string>(s, "gate_model", "settings", isStr, "字符串") ?? "",
        broken: optional<string>(s, "broken", "settings", isStr, "字符串"),
      },
      agents: list(o, "agents", "登记表").map(agent),
      devices: o.devices === undefined || o.devices === null ? [] : list(o, "devices", "登记表").map(device),
      names: o.names === undefined || o.names === null ? {} : agentNames(o.names),
      rules: o.rules === undefined || o.rules === null ? [] : list(o, "rules", "登记表").map(ruleText),
      adding: o.adding === undefined || o.adding === null ? [] : list(o, "adding", "登记表").map(addingItem),
      places: o.addable_on === undefined || o.addable_on === null ? null : list(o, "addable_on", "登记表").map(addPlace),
    };
  });
}

function addingItem(x: unknown): AddingItem {
  const what = "添加中的智能体";
  const o = object(x, what);
  const kind = str(o, "kind", what);
  // 12-23 以前只能加在服务器上，没有 key、step。
  return { key: optionalText(o, "key", what) || `server/${kind}`, shown: optionalText(o, "shown", what) || kind, session: optionalText(o, "session", what), started: optionalText(o, "started", what), step: optionalText(o, "step", what) || "install" };
}

function addPlace(x: unknown): AddPlace {
  const o = object(x, "能加的地方");
  return { device: str(o, "device", "能加的地方"), online: maybeBool(o, "online", "能加的地方"), kinds: list(o, "kinds", "能加的地方").map(addableItem) };
}

function addableItem(x: unknown): AddableItem {
  const o = object(x, "可添加的智能体");
  const kind = str(o, "kind", "可添加的智能体");
  return { kind, shown: optionalText(o, "shown", "可添加的智能体") || kind, ready: optional<boolean>(o, "ready", "可添加的智能体", isBool, "布尔值") ?? false, note: optionalText(o, "note", "可添加的智能体") };
}

function agentNames(x: unknown): Record<string, AgentName> {
  const o = object(x, "登记表的 names");
  const out: Record<string, AgentName> = {};
  for (const [kind, v] of Object.entries(o)) {
    const n = object(v, `叫法 ${kind}`);
    out[kind] = { shown: str(n, "shown", `叫法 ${kind}`), aliases: strings(n, "aliases", `叫法 ${kind}`) };
  }
  return out;
}

function ruleText(x: unknown): RuleText {
  const o = object(x, "派活规矩");
  return { key: str(o, "key", "派活规矩"), title: str(o, "title", "派活规矩"), text: str(o, "text", "派活规矩"),
    tone: optional<string>(o, "tone", "派活规矩", isStr, "字符串") ?? "" };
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
    talk: s("talk"),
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

/** 新格式的「协同」限制（`collab`）。 */
function collab(x: unknown, what: string): Collab {
  const o = object(x, what);
  const mode = str(o, "mode", what);
  if (mode === "auto" || mode === "none") return { mode };
  if (mode !== "only") throw new Bad(`${what}的 mode 不对：${mode}`);
  return { mode, agent: str(o, "agent", what), model: optionalText(o, "model", what), effort: optionalText(o, "effort", what) };
}

/** 回复里的限制：有新格式 `collab` 用它；只有旧格式 `value`（旧 cc-agents）的读成只用某一个，没有就是自动。 */
function replyCollab(o: Obj, what: string): Collab {
  if (o.collab !== undefined && o.collab !== null) return collab(o.collab, what);
  if (o.value === undefined || o.value === null) return COLLAB_AUTO;
  const c = object(o.value, what);
  return { mode: "only", agent: str(c, "exec", what), model: optionalText(c, "model", what), effort: optionalText(c, "effort", what) };
}

/** `session-set`（和旧 exe 用的 `session-get`）的回复。 */
export function parseSessionReply(text: string): Parsed<SessionReply> {
  const what = "对话的「协同」限制";
  return parse(text, what, (o) => ({ session: str(o, "session", what), collab: replyCollab(o, what) }));
}

/** `participants`：这个对话里的参与者，连同「协同」限制。 */
export function parseParticipants(text: string): Parsed<ParticipantsReply> {
  const what = "对话的参与者";
  return parse(text, what, (o) => ({
    session: str(o, "session", what),
    collab: replyCollab(o, what),
    participants: list(o, "participants", what).map((x) => {
      const p = object(x, "参与者");
      const agentKey = str(p, "agent", "参与者");
      const pw = `参与者 ${agentKey}`;
      const at = str(p, "at", pw);
      return {
        agent: agentKey,
        exec: optionalText(p, "exec", pw) || agentKey.slice(agentKey.lastIndexOf("/") + 1),
        device: optionalText(p, "device", pw) || (agentKey.includes("/") ? agentKey.slice(0, agentKey.indexOf("/")) : ""),
        status: optionalText(p, "status", pw),
        running: optional<boolean>(p, "running", pw, isBool, "布尔值") ?? false,
        task: optionalText(p, "task", pw),
        task_type: optionalText(p, "task_type", pw),
        talk: optionalText(p, "talk", pw),
        at,
        updated: optionalText(p, "updated", pw) || at,
        count: optional<number>(p, "count", pw, isNum, "数字") ?? 1,
      };
    }),
  }));
}

/** `talk`：一场讨论的原话。 */
export function parseTalk(text: string): Parsed<Talk> {
  return parse(text, "讨论原话", (o) => {
    const id = str(o, "id", "讨论原话");
    const what = `讨论 ${id}`;
    return {
      id,
      session: optionalText(o, "session", what),
      rounds: list(o, "rounds", what).map((x) => {
        const r = object(x, `${what}的一轮`);
        const rw = `${what}的一轮`;
        return {
          round: num(r, "round", rw),
          at: optionalText(r, "at", rw),
          question: str(r, "question", rw),
          agents: r.agents === undefined || r.agents === null ? [] : strings(r, "agents", rw),
          answers: (r.answers === undefined || r.answers === null ? [] : list(r, "answers", rw)).map((y) => {
            const a = object(y, `${rw}的回答`);
            const aw = `${rw}的回答`;
            return {
              agent: str(a, "agent", aw),
              record: str(a, "record", aw),
              status: optionalText(a, "status", aw),
              model: optionalText(a, "model", aw),
              effort: optionalText(a, "effort", aw),
              text: optionalText(a, "text", aw),
              error: optionalText(a, "error", aw),
              duration_s: optional<number>(a, "duration_s", aw, isNum, "数字"),
              at: optionalText(a, "at", aw),
            };
          }),
        };
      }),
    };
  });
}

/** `changes`：托管记录，新的在前。 */
export function parseChanges(text: string): Parsed<Change[]> {
  return parse(text, "托管记录", (o) =>
    list(o, "changes", "托管记录").map((x) => {
      const c = object(x, "托管记录");
      const what = `托管记录 ${typeof c.id === "string" ? c.id : ""}`.trim();
      return {
        id: optionalText(c, "id", what),
        at: str(c, "at", what),
        path: str(c, "path", what),
        old: c.old ?? null,
        new: c.new ?? null,
        by: optionalText(c, "by", what),
        source: optionalText(c, "source", what),
        reason: optionalText(c, "reason", what),
        undo: optionalText(c, "undo", what),
        revert: optionalText(c, "revert", what),
        session: optionalText(c, "session", what),
        why: optionalText(c, "why", what),
      };
    }),
  );
}

function approval(x: unknown): Approval {
  const o = object(x, "待批准");
  const id = str(o, "id", "待批准");
  const what = `待批准 ${id}`;
  const text = (key: string) => str(o, key, what);
  return {
    id,
    created: text("created"),
    expires: text("expires"),
    status: text("status"),
    agent: text("agent"),
    run: text("run"),
    session: optionalText(o, "session", what),
    project: optionalText(o, "project", what),
    where: text("where"),
    what: text("what"),
    why: optionalText(o, "why", what),
    category: optionalText(o, "category", what),
    by: optionalText(o, "by", what),
    decided_at: optionalText(o, "decided_at", what),
  };
}

/** `approvals`：待批准，新的在前（还开着的和 7 天内的）。 */
export function parseApprovals(text: string): Parsed<Approval[]> {
  return parse(text, "待批准", (o) => list(o, "approvals", "待批准").map(approval));
}

/** `decide` 的回复：改成了没有（`ok`：不是还在等的就没改，比如已在「派活」对话里点过、过期了）和那一条现在的样子。 */
export function parseDecide(text: string): Parsed<{ ok: boolean; approval: Approval }> {
  return parse(text, "批准结果", (o) => ({ ok: bool(o, "ok", "批准结果"), approval: approval(o) }), true);
}

/** 旧 hubd 不认识 `agents` 请求时回的报错（见 ws.rs 的 `serve`、model.ts 的 `serverErrorText`）。 */
export function isAgentsUnsupported(message: string): boolean {
  return message.startsWith("无法解析消息：unknown variant `agents`");
}

/** 服务器没装登记表（`cc-agents` 没公开，别人自己装的 hubd 都没有）时每个操作回的话；后一种是 12-24 前的 hubd 转来的 systemd 原话。 */
export const isAgentsAbsent = (message: string): boolean => message === "服务器没有配置登记表命令" || message.startsWith("Failed to find executable ");

// ---- 请求体 ----

/** `set` 能改的路径。 */
export const settingPath = (name: "auto") => `settings.${name}`;
export const agentPath = (key: string, name: "enabled" | "model" | "effort") => `agents.${key}.${name}`;

export const setBody = (path: string, value: unknown) => JSON.stringify({ path, value });
export const participantsBody = (session: string) => JSON.stringify({ session });
export const talkBody = (id: string) => JSON.stringify({ id });
export const addingSessionBody = (key: string, session: string) => JSON.stringify({ device: key.slice(0, key.indexOf("/")), kind: key.slice(key.indexOf("/") + 1), session });
export const undoBody = (id: string) => JSON.stringify({ id });
export const unlockBody = (agent: string, field: string) => JSON.stringify({ agent, field });
/** 点了待批准的卡片（by 由服务器记成 ui）。 */
export const decideBody = (id: string, decision: "allow" | "deny") => JSON.stringify({ id, decision });

/** 存「协同」限制：自动不存（null）；只用某一个只带非空的模型、强度（只有旧 exe 存过）。 */
export function sessionSetBody(session: string, collab: Collab): string {
  // 开着自动也明确存（12-15 晚起）：没设过的才跟“新对话默认开不开”。
  if (collab.mode === "auto") return JSON.stringify({ session, value: { mode: "auto" } });
  if (collab.mode === "none") return JSON.stringify({ session, value: { mode: "none" } });
  const value = { mode: "only", agent: collab.agent, ...(collab.model ? { model: collab.model } : {}), ...(collab.effort ? { effort: collab.effort } : {}) };
  return JSON.stringify({ session, value });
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

/** 时间读得懂（读不懂的恢复、作废时间不写进句子）。 */
export const isTime = (iso: string | null | undefined): iso is string => !!iso && !Number.isNaN(new Date(iso).getTime());

/** 时间（本地时区）：今天、昨天、明天（恢复、作废时间）写“今天 时分”这样，其余写“月-日 时分”，跨年带年份；读不懂就原样返回。 */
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
  if (diff === -1) return `明天 ${clock}`;
  const date = `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return d.getFullYear() === today.getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}-${date} ${clock}`;
}

/** 多久以前：刚刚、N 分钟前、N 小时前，一天以上写时间（同 `whenText`）；读不懂原样返回。 */
export function agoText(iso: string | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const minutes = Math.floor((now - t) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return whenText(iso, now);
}

/** 设备的显示名：中枢自己在登记表里叫 `server`。 */
export const deviceName = (device: string): string => (device === "server" ? "服务器" : device);

const LATIN = /[A-Za-z0-9.)\]]/;
/** 中文标点：前后都不空格。 */
const PUNCT = /[，。：；！？、（）「」《》“”]/;

/** 拼成一句：中文和英文、数字之间空一格，中文和中文之间、挨着中文标点的不空（“laptop 的 ChatGPT”“服务器的 antigravity”“ChatGPT：…”）。 */
export function zh(...parts: string[]): string {
  return parts.filter(Boolean).reduce((text, part) => {
    const a = text.slice(-1);
    const b = part[0]!;
    const gap = text && !PUNCT.test(a) && !PUNCT.test(b) && (LATIN.test(a) || LATIN.test(b));
    return gap ? `${text} ${part}` : text + part;
  }, "");
}

/**
 * 别名 → 种类（cc-exec、钩子 `collab-context` 认的同一套，大小写都行）；不是别名的原样返回。ChatGPT 的种类 12-24 前叫 codex：
 * 旧对话里写的、没升级的服务器给的还是它。
 */
const ALIASES: Record<string, string> = { gemini: "antigravity", 反重力: "antigravity", agy: "antigravity", codex: "chatgpt" };
/** 服务器给的叫法（读到登记表时由 `setServerNames` 换上）；没读到之前用这里内置的 `ALIASES`、`AGENT_NAMES`。 */
let serverNames: Record<string, AgentName> = {};
/** 读到登记表时调用（`agentsStore.ts`）：显示名、@ 菜单、认 @ 都改按服务器给的叫法（12-17 起叫法只在服务器写一份）。 */
export function setServerNames(names: Record<string, AgentName>): void {
  serverNames = names;
}
export const kindOfAlias = (name: string): string => {
  const n = name.toLowerCase();
  for (const [kind, v] of Object.entries(serverNames)) if (kind === n || v.aliases.includes(n)) return kind;
  return ALIASES[n] ?? name;
};
/** 种类或 `<设备>/<种类>`：种类换成登记表里的那个（旧对话的输出、专属对话的编号里可能是旧的）。 */
export const refOf = (ref: string): string => {
  const at = ref.lastIndexOf("/") + 1;
  return ref.slice(0, at) + kindOfAlias(ref.slice(at));
};
/** @ 认哪些名字（小写）：服务器给了就是它的所有叫法和显示名，没给是内置的。 */
export const mentionNames = (): string[] => {
  const known = Object.entries(serverNames);
  if (known.length === 0) return [...Object.keys(ALIASES), ...Object.keys(AGENT_NAMES)];
  return [...new Set(known.flatMap(([kind, v]) => [kind, v.shown.toLowerCase(), ...v.aliases]))];
};

/** 智能体的显示名，大小写照官方；别名照种类，别的种类原样。 */
const AGENT_NAMES: Record<string, string> = { chatgpt: "ChatGPT", grok: "Grok", antigravity: "Antigravity" };
export const agentName = (kind: string): string => serverNames[kindOfAlias(kind)]?.shown ?? AGENT_NAMES[kindOfAlias(kind)] ?? kind;

/** `<设备>/<种类>` 写成“laptop 的 ChatGPT”（中枢自己写“服务器的 Antigravity”）；只有种类的写显示名。 */
export const agentText = (ref: string): string => (ref.includes("/") ? zh(deviceName(ref.slice(0, ref.indexOf("/"))), "的", agentName(ref.slice(ref.indexOf("/") + 1))) : agentName(ref));

/** 请示里的命令在一行里最多写这么多字。 */
const WHAT_MAX = 60;

/** 一条请示说的事：“Antigravity 要在电脑上执行 git push”（输入框上面那行、设备页“要你处理”共用；客户端通知 `client/src/approvals.rs` 照这个写）。 */
export function requestText(a: Pick<Approval, "agent" | "where" | "what">): string {
  const what = a.what.length > WHAT_MAX ? `${a.what.slice(0, WHAT_MAX)}…` : a.what;
  return `${agentName(a.agent.slice(a.agent.lastIndexOf("/") + 1))} 要${a.where === "box" ? "在服务器的沙箱里做" : "在电脑上执行"} ${what}`;
}

/** 有产品标志的种类（`AgentIcon.tsx` 画）。 */
export type AgentBrand = "chatgpt" | "grok" | "antigravity";
const BRANDS: readonly string[] = ["chatgpt", "grok", "antigravity"] satisfies AgentBrand[];

/**
 * 种类或 `<设备>/<种类>` 用哪个产品标志（用户 12-15 要真实的产品图标）；别的种类、空的是 null，画通用图标。认“是不是 ChatGPT”
 * 也用它：没升级的服务器登记表里还是旧的种类名。
 */
export const agentBrand = (ref: string): AgentBrand | null => {
  const kind = kindOfAlias(ref.slice(ref.lastIndexOf("/") + 1));
  const brand = ALIASES[kind] ?? kind;
  return BRANDS.includes(brand) ? (brand as AgentBrand) : null;
};

/** 没有产品标志的种类画的圆形里写的字：显示名的第一个字（字母大写）；空的写“?”。 */
export function agentInitial(ref: string): string {
  const name = agentName(ref.slice(ref.lastIndexOf("/") + 1)).trim();
  const first = [...name][0];
  return first ? first.toUpperCase() : "?";
}

const ADDING_STEPS: Record<string, string> = { install: "正在装", login: "等你登录" };
const DAY = 24 * 60 * 60 * 1000;

/** 左栏“添加中”那行右边的标签：走到哪一步；停了超过一天的说一声（时间读不懂的不算）。 */
export const addingFlag = (a: Pick<AddingItem, "started" | "step">, now: number = Date.now()): { text: string; stale: boolean } =>
  (now - Date.parse(a.started) > DAY ? { text: "停了一天多", stale: true } : { text: ADDING_STEPS[a.step] ?? "正在检查", stale: false });

/** 添加菜单第一层的一行：装在哪；离线的、都有了的灰着。 */
export function placeRow({ device, online, kinds }: AddPlace): { label: string; hint: string; disabled: boolean } {
  if (device === "server") return { label: deviceName(device), hint: "装这里，哪台电脑的项目都能做", disabled: false };
  if (!kinds.length) return { label: device, hint: "都装好了", disabled: true };
  return online === false ? { label: device, hint: "离线，开机后再加", disabled: true } : { label: device, hint: kinds.map((k) => k.shown).join("、"), disabled: false };
}

/** 其他智能体的名字最长写多少字。 */
export const OTHER_NAME_MAX = 40;

/** “其他…”里写的名字：去掉首尾空白；空的、太长、带换行的不行（返回原因）。 */
export function otherNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "先写名字";
  if (/[\r\n]/.test(name)) return "名字写一行";
  if ([...name].length > OTHER_NAME_MAX) return `名字最多 ${OTHER_NAME_MAX} 个字`;
  return null;
}

/** 添加、移除都是在对话里说这么一句，由 Claude 照技能 `add-agent` 做。 */
export const addText = (device: string, shown: string): string => zh("把", shown.trim(), toPlace(device));
export const toPlace = (device: string): string => zh("加到", deviceName(device), "上");
export const removeText = (shown: string): string => zh("把", shown, "从服务器上移除");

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

/** 在线状态的文字和样式（`.dot` 的类名）。 */
export function onlineView(online: boolean | null): { text: string; dot: "online" | "offline" | "" } {
  if (online === true) return { text: "在线", dot: "online" };
  if (online === false) return { text: "离线", dot: "offline" };
  return { text: "不知道", dot: "" };
}

/** 执行器行上要看得出来的状态：停用、暂停、未登录、未安装。 */
export function agentFlags(a: Pick<AgentInfo, "enabled" | "login" | "pause">): { text: string; tone: Tone }[] {
  const flags: { text: string; tone: Tone }[] = [];
  if (!a.enabled) flags.push({ text: "已停用", tone: "muted" });
  else if (a.pause) flags.push({ text: "暂停", tone: "wait" });
  if (a.login === "未登录") flags.push({ text: "未登录", tone: "bad" });
  else if (a.login === "未安装") flags.push({ text: "未安装", tone: "bad" });
  return flags;
}

/** 权限档的名字（托管记录用）；每一档能做什么由服务器给（`can`）。 */
const TIERS: Record<string, string> = { research: "查资料", read: "只读", write: "可改", full: "完全放开" };
export const tierName = (tier: string): string => TIERS[tier] ?? tier;
/** 公司项目这一项的值。 */
export const companyText = (on: boolean): string => (on ? "放行" : "不放行");

/** 你固定用的模型、思考深度（`locked` 里有它）；没固定是空串，Claude 每次按任务自己选，登记表里剩下的值只给没有 Claude 在场的调用（bot 派活）。 */
export const pinned = (a: Pick<AgentInfo, "locked" | "model" | "effort">, field: "model" | "effort"): string => (a.locked.includes(field) ? a[field] : "");

/** 设备上的默认模型 / 强度的显示名。 */
export const defaultChoice = (value: string): string => value || "设备上的默认";

/** 一个任务的标题：任务单第一行，没有就用 id。 */
export const taskTitle = (r: Pick<LogRecord, "task" | "id">): string => r.task?.split("\n")[0]?.trim() || r.id;

// ---- 分组和筛选 ----

export interface DeviceGroup {
  device: string;
  agents: AgentInfo[];
  /** 正在往这台上加的。 */
  adding: AddingItem[];
  /** 设备在线状态：执行器里有一个在线就算在线，全是离线算离线，其余不知道。 */
  online: boolean | null;
}

/** 按设备分组：设备按名字排序，组内按种类排序；一家都还没有、正在加第一家的设备也有一组。 */
export function groupByDevice(agents: AgentInfo[], adding: AddingItem[] = []): DeviceGroup[] {
  const at = (key: string) => key.slice(0, key.indexOf("/"));
  return [...new Set([...agents.map((a) => a.device), ...adding.map((a) => at(a.key))])].sort((a, b) => a.localeCompare(b)).map((device) => {
    const here = agents.filter((a) => a.device === device).sort((a, b) => a.exec.localeCompare(b.exec));
    const online = here.some((a) => a.online === true) ? true : here.length > 0 && here.every((a) => a.online === false) ? false : null;
    return { device, agents: here, adding: adding.filter((a) => at(a.key) === device), online };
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

/** 两个记录页按智能体筛：全部，再是有记录的各家（多的在前），带条数；正在筛的那家没有记录也列着。`keys` 是每条记录里的智能体，没有的是空串。 */
export function agentFilters(keys: string[], only: string | null): { key: string; label: string; count: number }[] {
  const counts = new Map<string, number>(only ? [[only, 0]] : []);
  for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [{ key: "", label: "全部智能体", count: keys.length }, ...[...counts].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, label: agentText(key), count }))];
}

/** 当前选中项还在不在（登记表变了，选中的执行器可能没了；正在添加的也算在）：没了回到自动指派。 */
export function validSel(sel: AgentSel, agents: { key: string }[]): AgentSel {
  return sel === "auto" || sel === "log" || sel === "changes" || agents.some((a) => a.key === sel) ? sel : "auto";
}
