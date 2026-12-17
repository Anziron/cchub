/**
 * 「设备」页的一句话（12-15 减负，用户定：总览一句结论、只列要你处理的；详情第一层只放结论、细节点进去；只标手动改过的）。
 * 纯逻辑，测试 web/test/agentsBrief.test.ts。解析在 agents.ts，托管的显示规则（额度条、暂停、托管记录）在 managed.ts。
 */
import { agentName, agentText, agoText, companyText, deviceName, isTime, requestText, talkOnly, taskTitle, tierName, whenText, zh, type AgentInfo, type AgentStats, type Approval, type Change, type DeviceInfo, type LogRecord, type QueueItem, type Tone } from "./agents.ts";
import { CODEX_RO_COMMAND, execCall, withoutHeredocs } from "./collabSteps.ts";
import { pauseChange, QUOTA_FRESH_MS, QUOTA_LIMIT } from "./managed.ts";
import type { Thread } from "./model.ts";

/** 总览要知道的会话（`store.sessions`）：等批准的派活是发起它的会话里 CLI 的审批卡片。 */
export interface SessionLike {
  id: string;
  title: string;
  running: boolean;
  archived: boolean;
  thread: Pick<Thread, "asks">;
}

export interface TodoInput {
  agents: AgentInfo[];
  devices: DeviceInfo[];
  queue: QueueItem[];
  changes: Change[];
  sessions: Iterable<SessionLike>;
  /** 待批准（全部会话的，`cc-agents hub approvals`）。 */
  approvals: readonly Approval[];
}

/**
 * 点了做什么：马上恢复（撤销设下暂停的托管改动）、看看（进那个智能体）、展开排着的活、去批准（打开那个会话）、
 * 就地批准或拒绝（不是在对话里派的请示，没有别处能点）。
 */
export type TodoAction =
  | { kind: "resume"; change: string; agent: string }
  | { kind: "agent"; agent: string }
  | { kind: "queue"; items: QueueItem[] }
  | { kind: "session"; session: string }
  | { kind: "decide"; approval: string };

/** 要你处理的一件事（用户 12-15 定三种，额度到 80% 不算；12-17 加服务器上的智能体等你批准的请示）。 */
export interface Todo {
  key: string;
  kind: "approval" | "request" | "agent" | "queue";
  text: string;
  /** 小字：什么时候恢复、作废；没有是空串。 */
  hint: string;
  action: TodoAction;
}

/** “laptop 的 codex”；中枢自己写“服务器的 antigravity”。 */
const whose = (a: Pick<AgentInfo, "device" | "exec">) => agentText(`${a.device}/${a.exec}`);

/**
 * 智能体用不了了：启用着，且登录失效、连续失败、找不到，或没登录、没装。你停用的、正在升级的（自己会好）不算。
 */
function agentTodo(a: AgentInfo, changes: Change[], now: number): Todo | null {
  if (!a.enabled) return null;
  const todo = (text: string, hint = "", action: TodoAction = { kind: "agent", agent: a.key }): Todo => ({ key: `agent:${a.key}`, kind: "agent", text, hint, action });
  const kind = a.pause?.kind;
  if (kind === "failures") {
    // 马上恢复 = 撤销设下这次暂停的那条托管改动（同详情的暂停横幅）；找不到那条就只能进去看看。
    const change = pauseChange(changes, a);
    return todo(zh(whose(a), "连续失败，暂停中"), isTime(a.pause?.until) ? `${whenText(a.pause.until, now)} 自动恢复` : "", change ? { kind: "resume", change, agent: a.key } : undefined);
  }
  if (kind === "login") return todo(zh(whose(a), "登录失效"), "重新登录后自动恢复");
  if (kind === "missing") return todo(zh(deviceName(a.device), "上找不到", agentName(a.exec)), "装回来后自动恢复");
  if (kind === "upgrade") return null;
  if (a.login === "未登录") return todo(zh(whose(a), "没登录"));
  if (a.login === "未安装") return todo(zh(deviceName(a.device), "上没装", agentName(a.exec)));
  return null;
}

/** 排着的活在哪台设备（旧 cc-agents 不报设备，看执行器的 `<设备>/<种类>`）。 */
export const queueDevice = (q: Pick<QueueItem, "device" | "agent">): string => q.device || q.agent.slice(0, Math.max(0, q.agent.indexOf("/")));

/** 设备离线、活在等它（排着的活由 botd 在设备上线后派）：活自己报的在线为准，没报看设备列表。 */
function waitsOffline(q: QueueItem, devices: DeviceInfo[]): boolean {
  if (q.expired) return false;
  if (q.online !== undefined && q.online !== null) return q.online === false;
  return devices.find((d) => d.name === queueDevice(q))?.online === false;
}

/** 设备离线还有活在排队：按设备合成一条，写最早什么时候作废；点开是那几个活。 */
function queueTodos(queue: QueueItem[], devices: DeviceInfo[], now: number): Todo[] {
  const byDevice = new Map<string, QueueItem[]>();
  for (const q of queue) if (waitsOffline(q, devices)) byDevice.set(queueDevice(q), [...(byDevice.get(queueDevice(q)) ?? []), q]);
  return [...byDevice.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dev, items]) => {
      const first = items.map((q) => q.expires ?? "").filter((e) => !Number.isNaN(new Date(e).getTime())).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];
      return {
        key: `queue:${dev}`,
        kind: "queue",
        text: zh(deviceName(dev), `离线，${items.length} 个活等它上线`),
        hint: first ? `${whenText(first, now)} 前不上线就作废` : "",
        action: { kind: "queue", items },
      } satisfies Todo;
    });
}

/** 讨论的对象：`<种类>` 或 `<设备>/<种类>`，可带 `:模型`、`@强度`（只写是谁）；`auto` 是能讨论的每种一台。 */
const askTargets = (targets: string): string =>
  targets === "auto" ? "几个智能体" : targets.split(",").filter(Boolean).map((t) => agentText(t.replace(/[:@].*$/, ""))).join("、");

/** Claude 要跑的这条命令是不是派活或讨论（和服务器上把关的钩子同一套，规则在 `collabSteps.ts`）：是就说成一句（“要派 ChatGPT 改代码”“要问 Grok、Antigravity”），不是返回 null。 */
export function dispatchText(command: string): string | null {
  const call = execCall(command);
  if (call?.kind === "dispatch") {
    const doing = call.mode === "rw" ? "改代码" : "只读调查";
    return call.targets[0] === "auto" ? zh("要自动挑人派活", doing) : zh("要派", agentText(call.targets[0]!), doing);
  }
  if (call) return zh("要问", askTargets(call.targets.join(",")));
  if (CODEX_RO_COMMAND.test(withoutHeredocs(command))) return "要派 codex 只读调查";
  return null;
}

/** 等你批准的派活：在跑的会话里，Claude 跑 cc-exec 派活或讨论、停在没回答的审批卡片上（钩子回了 ask，或权限规则要问）。 */
function approvalTodos(sessions: Iterable<SessionLike>): Todo[] {
  const todos: Todo[] = [];
  for (const s of sessions) {
    if (!s.running || s.archived) continue;
    for (const ask of s.thread.asks.values()) {
      const command = ask.input.command;
      if (ask.sent || ask.expired || ask.kind !== "approval" || ask.toolName !== "Bash" || typeof command !== "string") continue;
      const what = dispatchText(command);
      if (!what) continue;
      todos.push({ key: `approval:${s.id}:${ask.requestId}`, kind: "approval", text: zh(`「${s.title || "没有标题的会话"}」里 Claude`, what), hint: "等你批准", action: { kind: "session", session: s.id } });
    }
  }
  return todos;
}

/** 还剩几分钟（请示 10 分钟没人点按拒绝）。 */
const leftText = (expires: string, now: number): string => {
  const minutes = Math.floor((Date.parse(expires) - now) / 60_000);
  return minutes >= 1 ? `还剩 ${minutes} 分钟` : "不到 1 分钟";
};

/**
 * 服务器上的智能体等你批准的请示（12-17）：没过期、还在等的，早的在前。对话里派的写是哪个对话、点了进去批（卡片在那里，
 * 看得到为什么问你）；会话列表里没有的（终端里派的、会话已删）就在这里批。
 */
function requestTodos(approvals: readonly Approval[], sessions: SessionLike[], now: number): Todo[] {
  return approvals
    .filter((a) => a.status === "pending" && Date.parse(a.expires) > now)
    .sort((a, b) => Date.parse(a.created) - Date.parse(b.created))
    .map((a) => {
      const s = a.session ? sessions.find((x) => x.id === a.session) : undefined;
      const hint = `等你批准 · ${leftText(a.expires, now)}`;
      return s
        ? { key: `request:${a.id}`, kind: "request", text: `「${s.title || "没有标题的会话"}」里 ${requestText(a)}`, hint, action: { kind: "session", session: s.id } }
        : { key: `request:${a.id}`, kind: "request", text: requestText(a), hint: `${hint} · 不是在对话里派的`, action: { kind: "decide", approval: a.id } };
    });
}

/** 最近一次检查（托管探测）的时间：看设备的，旧 cc-agents 没有设备列表时看智能体的；都没有是空串。 */
function lastProbe(devices: DeviceInfo[], agents: AgentInfo[]): string {
  const times = [...devices.map((d) => d.probed_at), ...(devices.length ? [] : agents.map((a) => a.observed?.probed_at ?? ""))];
  return times.filter((t) => !Number.isNaN(new Date(t).getTime())).sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ?? "";
}

/** 总览顶上的一句结论：都正常，或几件事要你处理；小字是上次检查是多久以前。 */
export function overviewHead(todos: Todo[], devices: DeviceInfo[], agents: AgentInfo[], now: number = Date.now()): { ok: boolean; text: string; hint: string } {
  const probed = lastProbe(devices, agents);
  const hint = probed ? `${agoText(probed, now)}检查过` : "";
  return todos.length ? { ok: false, text: `${todos.length} 件事要你处理`, hint } : { ok: true, text: "都正常", hint };
}

/** 做的是哪一类：讨论、改代码、其余算只读调查。 */
function workKind(r: Pick<LogRecord, "task_type" | "mode">): "talk" | "write" | "read" {
  if (r.task_type === "讨论") return "talk";
  return r.task_type === "改代码" || r.mode === "rw" || r.mode === "w" ? "write" : "read";
}

const DOING = { talk: "在讨论", write: "在改", read: "在查" };
const DONE = { talk: "答了", write: "改完", read: "查完" };

/**
 * 派活记录的一行一句（用户 12-15 定：一行只放状态、一句话、时间，细节点开看）：谁、做到哪、做的什么，审查没过的说一声；
 * 排着的带上什么时候作废。`showAgent` 为假时（智能体自己的记录里）不写是谁。
 */
export function recordSentence(r: LogRecord, now: number = Date.now(), showAgent = true): string {
  const who = showAgent ? agentText(r.agent) : "";
  const title = taskTitle(r);
  const kind = workKind(r);
  const review = r.review === "fail" ? "（审查没过）" : "";
  switch (r.status) {
    case "started":
      // 开始了、3 小时没动静的（进程多半没了）不再说“在查”（同「协同」的参与者）。
      return zh(who, isRunning(r, now) ? `${DOING[kind]}：` : "很久没动静：", title);
    case "done":
      return zh(who, `${DONE[kind]}：`, title) + review;
    case "failed":
      return zh(who, "没做成：", title) + review;
    case "queued":
      return zh(who ? zh("排队等", who, "：") : "排队：", title) + (isTime(r.expires) ? `（${whenText(r.expires, now)} 前不上线就作废）` : "");
    case "expired":
      return zh(who, "没等到设备上线，作废：", title);
    case "cancelled":
      return zh("撤销了：", title);
    default:
      return zh(who ? `${who}（${r.status ?? "状态不明"}）：` : `${r.status ?? "状态不明"}：`, title);
  }
}

export interface BusyLine {
  key: string;
  status: "started" | "queued";
  text: string;
  time: string;
}

/** 开始了、这么久没动静的不再算在做（同服务器 `participants` 的 running）。 */
export const STALE_MS = 3 * 3600_000;

/** 进行中：开始了、没结束，3 小时内有动静。 */
export const isRunning = (r: Pick<LogRecord, "status" | "at" | "updated">, now: number): boolean => r.status === "started" && now - new Date(r.updated || r.at).getTime() <= STALE_MS;

/**
 * 总览的“正在做”：进行中的派活一行一句（谁在做什么、多久以前开始），再加设备在线、马上要派的排队活；
 * 设备离线排着的已经在“要你处理”里，不重复列。没有就是空的，整块不显示。
 */
export function busyLines(records: LogRecord[], queue: QueueItem[], devices: DeviceInfo[], now: number = Date.now()): { title: string; lines: BusyLine[] } {
  const running = records.filter((r) => isRunning(r, now)).map((r): BusyLine => ({
    key: r.id,
    status: "started",
    text: recordSentence(r, now),
    time: agoText(r.at, now),
  }));
  const waiting = queue.filter((q) => !q.expired && !waitsOffline(q, devices)).map((q): BusyLine => ({
    key: q.id,
    status: "queued",
    text: zh("排队等", agentText(q.agent), "：", q.title || q.id),
    time: agoText(q.at, now),
  }));
  const title = [running.length ? `正在做 ${running.length}` : "", waiting.length ? `排队 ${waiting.length}` : ""].filter(Boolean).join(" · ");
  return { title, lines: [...running, ...waiting] };
}

const time = (iso: string | null | undefined): number => (iso ? new Date(iso).getTime() : NaN);

/**
 * 详情第一层的额度一句话（下面才是额度条）：还剩多少、几点恢复，看用得最多、还没过恢复时间的窗口（几个窗口时写是哪个）；
 * 到 80%（自动派要你批准）黄、用完红。按量计费、读不到、太旧、后台说不能用各写一句（同 managed.ts 的 `quotaView`）。
 */
export function quotaBrief(a: Pick<AgentInfo, "billing" | "observed">, now: number = Date.now()): { text: string; tone: Tone } {
  const muted = (text: string) => ({ text, tone: "muted" as Tone });
  if (a.billing === "metered") return muted("按量计费（API key）");
  const seen = a.observed;
  if (!seen) return muted("还没检查过");
  const q = seen.quota;
  if (!q) return muted(seen.quota_error ? `读不到额度：${seen.quota_error}` : "读不到额度");
  if (!(now - time(q.checked_at) <= QUOTA_FRESH_MS)) return muted(`额度是 ${agoText(q.checked_at, now) || "很久以前"}读的，太旧了`);
  if (q.allowed === false) return { text: "后台说额度现在不能用", tone: "bad" };
  if (!q.windows.length) return muted("没读到额度");
  const live = q.windows.filter((w) => w.resets_at === null || !(time(w.resets_at) <= now));
  if (!live.length) return muted("过了恢复时间，等下次读");
  const top = live.reduce((x, y) => (y.used > x.used ? y : x));
  const which = q.windows.length > 1 ? `（${top.name}）` : "";
  const back = isTime(top.resets_at) ? `，${whenText(top.resets_at, now)} 恢复` : "";
  if (top.used >= 100) return { text: `用完了${which}${back}`, tone: "bad" };
  return { text: `还剩 ${Math.max(0, Math.round(100 - top.used))}%${which}${back}`, tone: top.used >= QUOTA_LIMIT ? "wait" : "ok" };
}

/** 近 30 天一句话（代替原来的四张数字卡片）。 */
export function statsText(s: AgentStats): string {
  if (!s.total) return "没派过活";
  return s.failed ? `派了 ${s.total} 次，失败 ${s.failed} 次` : `派了 ${s.total} 次，没有失败`;
}

/** 备注在行里只露第一行的开头。 */
const NOTES_PEEK = 16;

/** 详情第一层的一行：名字 … 当前值 >，点了在右边原地打开第二层。 */
export interface DetailRow {
  key: "tier" | "company" | "model" | "effort" | "version" | "notes" | "log" | "changes";
  label: string;
  value: string;
  /** 手动改过、托管不再动它（只有托管管的默认模型、版本会有）。 */
  manual: boolean;
}

/** 托管自动升级的只有 npm 装的 codex（同 managed.ts 的 `managedMark`）。 */
export const autoUpgrades = (a: Pick<AgentInfo, "exec" | "observed">): boolean => a.exec === "codex" && a.observed?.install === "npm";

/** 设备上装的版本：登记表记的（托管升级的 codex），没有看探测到的。 */
export const versionOf = (a: Pick<AgentInfo, "version" | "observed">): string => a.version || a.observed?.version || "";

const count = (n: number | null) => (n === null ? "正在读取" : `${n} 条`);

/**
 * 详情第一层的几行（用户 12-15 定：第一层只放结论，细节点进去）：默认模型、推理强度、版本、给 Claude 的备注、两种记录。
 * 托管着的什么都不标，只有手动改过（锁定）的标“手动”；不能调强度的、看不到版本的不列。
 */
export function detailRows(a: AgentInfo, counts: { records: number | null; changes: number | null }): DetailRow[] {
  // 「权限」「公司项目」（12-16）只有你改，托管不动，不标“手动”；只接讨论的没有这两项。
  const rows: DetailRow[] = talkOnly(a) ? [] : [
    { key: "tier", label: "权限", value: tierName(a.tier), manual: false },
    { key: "company", label: "公司项目", value: companyText(a.company), manual: false },
  ];
  // 可用模型在“默认模型”的第二层里，锁定了也算这一行手动改过。
  rows.push({ key: "model", label: "默认模型", value: a.model || "设备上的默认", manual: a.locked.includes("model") || a.locked.includes("models") });
  if (a.efforts.length || a.effort) rows.push({ key: "effort", label: "推理强度", value: a.effort || "默认", manual: false });
  const version = versionOf(a);
  if (version) {
    const pinned = a.locked.includes("version");
    rows.push({ key: "version", label: "版本", value: pinned ? `${version} · 固定` : autoUpgrades(a) ? `${version} · 自动升级` : version, manual: pinned });
  }
  const first = a.notes.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  const peek = [...first].length > NOTES_PEEK ? `${[...first].slice(0, NOTES_PEEK).join("")}…` : first;
  rows.push(
    { key: "notes", label: "给 Claude 的备注", value: peek || "没写", manual: false },
    { key: "log", label: "派活记录", value: count(counts.records), manual: false },
    { key: "changes", label: "改动记录", value: count(counts.changes), manual: false },
  );
  return rows;
}

/** 要你处理的事：等批准的派活、智能体的请示、用不了的智能体、离线设备上排着的活（按这个顺序）。 */
export function todoItems(input: TodoInput, now: number = Date.now()): Todo[] {
  const sessions = [...input.sessions];
  const agents = input.agents.map((a) => agentTodo(a, input.changes, now)).filter((t): t is Todo => t !== null);
  return [...approvalTodos(sessions), ...requestTodos(input.approvals, sessions, now), ...agents, ...queueTodos(input.queue, input.devices, now)];
}
