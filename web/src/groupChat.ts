/**
 * 群聊式显示的纯逻辑（12-16「协同」放开权限，用户定；设计仓库 `plans/agents-open.md` 第 9 条和轮 2）：对话里有别家参与
 * （有一次认得出的派活或讨论）时整段按群聊显示——别家每次的话单独一条（讨论各家的回答、派活的结论、请示卡片），Claude 的
 * 那一段前面标 Claude；普通对话不变。认命令、解析输出、定状态还是 `collabSteps.ts`；组件在 `GroupMessage.tsx`。
 *
 * 规矩（12-16 用户看参考后定：像群聊、所有人一个样子；过程收成一行、点开才看；几家同答上下排）：
 * - 说话人：用户消息、别家的话之后，Claude 的第一样东西前面标 Claude（`head`）；一轮结束、提示、出错这类系统行不标，
 *   也不打断这一段。同一家接连说的几条（同一次派活的请示和结论）只有第一条出名字行，后面的带 `cont`。
 * - Claude 的一段（两个说话人之间）：它说的每句话都照常显示（12-26 用户定；原来只留开头和最后的话，长任务里中间说的几十句
 *   都看不到）；话和话之间跑的工具、派活和讨论那几行、思考、进展收成一行（`process`，`summary` 是摘要，`live` 是正在做的），
 *   点开是原样明细。等你批准的卡片、Claude 的提醒不收，放在那一行后面、下一句话前面。
 * - 派活、讨论那一行（`call`，收在 `process` 里）；各家的回答（`answer`）、派活的结论（`result`）在 Claude 那一段后面各成
 *   一条。输出认不出的把原文留在那一行（`raw`，照旧能展开看，不丢内容）；排队的那句话放 `note`。
 * - 请示（`request`，服务器上的智能体拿不准、等你点的事，`cc-agents approvals`）：按派活编号放在那一行和结论之间；
 *   对不上编号的放在最后一个还在跑的派活或讨论后面（等你点的、这台客户端看到过在等你点的，和它开始之后定了的：开始时间
 *   是第一次看到这次派活的时间，晚打开时比请示还晚，只按它筛的话点了批准卡片就不见了）；没有在跑的，还在等你点的放在
 *   最后一次派活或讨论后面（输出认不出、派活被停掉时不至于看不见）；别的不显示（旧的、看不到的那次）。
 * - 改智能体的那一步（`cc-agents set`…，12-22 智能体页）画成“✓ 改成了什么”小条，同提醒一样不收；后来又改回去的划掉。替你问完
 *   别家，Claude 只回一个“。”（技能 `tune-agent`），不显示。
 */
import { agentName, agentText, requestText, type Approval } from "./agents.ts";
import { questionRecord } from "./answers.ts";
import { changesOf, execContext, execOf, execState, execTitle, parseOutput, type DispatchOutput, type ExecCall, type ExecState, type TalkOutput } from "./collabSteps.ts";
import type { Item, RenderBlock, Thread, ToolItem } from "./model.ts";

/** 整个对话（不只是画出来的那几轮）里有没有一次认得出的派活或讨论：有就整段按群聊显示，翻上去也不变样。 */
export function isGroupThread(items: readonly Item[]): boolean {
  return items.some((item) => item.kind === "tool" && execOf(item) !== null);
}

/** 派活、讨论那一行（收在 `process` 里）。 */
export interface CallEntry {
  kind: "call";
  key: string;
  tool: ToolItem;
  call: ExecCall;
  state: ExecState;
  title: string;
  /** 是谁（`<设备>/<种类>` 或写的种类）：输出里有就照输出，没有照命令写的；讨论 auto 还不知道是谁时是空的。 */
  who: string[];
  /** 输出认不出时的原文（展开看）；认得出或没有输出是 null。 */
  raw: string | null;
  /** 排队的那句话（什么时候作废、怎么撤销）。 */
  note?: string;
}

interface ChangeEntry {
  kind: "change";
  key: string;
  said: string;
  undone: boolean;
}

/** 收起的那一行里的一样东西：原来的块（工具、思考、进展、回答过的卡片），或派活、讨论那一行。 */
export type ProcessPart = { kind: "block"; key: string; block: RenderBlock } | CallEntry;

/** 那一行正在做的：在跑的派活、讨论，或者正在用的工具。 */
export type ProcessLive = { kind: "call"; entry: CallEntry } | { kind: "tool"; tool: ToolItem };

export type GroupEntry =
  /** 照常显示的：Claude 的话、用户消息、系统行、等你批准的卡片、提醒；`head`：前面标 Claude。 */
  | { kind: "block"; key: string; block: RenderBlock; head: boolean }
  /** 改好了智能体的一项（“✓ …”）；`undone`：后来又改回去了。 */
  | (ChangeEntry & { head: boolean })
  /** Claude 两句话之间收起来的过程；`quiet`：不画（照样读它的后台输出）。 */
  | { kind: "process"; key: string; head: boolean; parts: ProcessPart[]; summary: string; live: ProcessLive | null; quiet?: boolean }
  /** 讨论里一家的回答。`cont`（别家的三种都有）：和上一条是同一家接连说的，不再出名字行。 */
  | { kind: "answer"; key: string; agent: string; model: string; seconds?: number; error?: string; text: string; talk?: string; cont?: boolean }
  /** 派活的结论（它的汇报、把关统计）和自动核对。 */
  | { kind: "result"; key: string; agent: string; run: DispatchOutput; state: ExecState; cont?: boolean }
  /** 请示（待批准）。 */
  | { kind: "request"; key: string; approval: Approval; cont?: boolean };

export interface GroupContext {
  thread: Pick<Thread, "items" | "tasks" | "asks" | "phase" | "activeTool">;
  /** 转后台跑的那几次读回来的输出（按输出文件）；没读到是 undefined。 */
  output?: (path: string) => string | undefined;
  /** 这个对话的待批准。 */
  approvals?: readonly Approval[];
  /** 这台客户端读到过它还在等你点（`agentsStore.ts` 的 `seen`）。 */
  seen?: (id: string) => boolean;
  /** 智能体的专属对话：过程那一行不摆出来（用户认可的样子里没有），在做什么看状态行。 */
  quiet?: boolean;
}

/** 一轮结束、本地提示、中断、出错：不标 Claude，也不打断 Claude 那一段。 */
const SYSTEM = new Set<Item["kind"]>(["turn", "notice", "interrupted", "error"]);
/** 对不上编号、已经定了的请示，在跑的那次开始前多久以内定的也算它的（两边的时钟差一点）。 */
const SLACK_MS = 60_000;

/** 去掉讨论对象后面的 `:模型`、`@强度`，只留是谁。 */
const who = (target: string) => target.replace(/[:@].*$/, "");

/** 一句话里的名字：服务器上的只写名字（Antigravity），设备上的带设备（laptop 的 ChatGPT），别名照种类。 */
export const whoText = (ref: string): string => (ref.startsWith("server/") ? agentName(ref.slice(ref.indexOf("/") + 1)) : agentText(ref));

/** 是谁：输出里有就照它（具体到哪台），没有照命令写的（讨论的 auto 还不知道）。 */
function people(call: ExecCall, talk: TalkOutput | null, run: DispatchOutput | null): string[] {
  if (call.kind === "dispatch") return [run?.agent ?? call.targets[0]!];
  const asked = talk?.asked.length ? talk.asked : talk?.answers.map((a) => a.agent) ?? [];
  if (asked.length) return asked;
  return call.targets.filter((t) => t !== "auto").map(who);
}

interface Parsed {
  tool: ToolItem;
  call: ExecCall;
  state: ExecState;
  text: string | null;
  talk: TalkOutput | null;
  run: DispatchOutput | null;
}

/** 这次调用的状态和输出：前台跑完的输出在工具结果里，转后台的按输出文件读回来的（读到后按它补判状态）。 */
function inspect(tool: ToolItem, call: ExecCall, ctx: GroupContext): Parsed {
  const first = execState(call, tool, execContext(ctx.thread, tool));
  const read = first.outputPath && first.output === undefined ? ctx.output?.(first.outputPath) : undefined;
  const state = read ? execState(call, tool, execContext(ctx.thread, tool, read)) : first;
  const text = state.output ?? read ?? null;
  const { talk, run } = text === null ? { talk: null, run: null } : parseOutput(call, text);
  return { tool, call, state, text, talk, run };
}

const time = (iso: string) => Date.parse(iso);
const byCreated = (a: Approval, b: Approval) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id.localeCompare(b.id));

/** 还在跑（定时读待批准、读后台输出也只看它，`Thread.tsx`、`GroupMessage.tsx`）。 */
export const isLive = (state: Pick<ExecState, "status">): boolean => state.status === "running";

/**
 * 请示按派活编号对上哪一次（讨论的是 `<讨论编号>-<轮>-<序号>` 的派活记录）；对不上的交给最后一个在跑的（等你点的、看到过
 * 在等你点的、它开始之后定了的），没有在跑的就把还在等你点的交给最后一次。
 */
function placeRequests(calls: Parsed[], approvals: readonly Approval[], seen: (id: string) => boolean = () => false): Map<ToolItem, Approval[]> {
  const placed = new Map<ToolItem, Approval[]>();
  const add = (tool: ToolItem, list: Approval[]) => list.length && placed.set(tool, [...(placed.get(tool) ?? []), ...list]);
  const rest: Approval[] = [];
  for (const a of approvals) {
    const owner = calls.find((c) => (c.run?.id && a.run === c.run.id) || (c.talk?.id && a.run.startsWith(`${c.talk.id}-`)));
    if (owner) add(owner.tool, [a]);
    else rest.push(a);
  }
  const live = [...calls].reverse().find((c) => isLive(c.state));
  if (live) {
    const since = live.state.since;
    add(live.tool, rest.filter((a) => a.status === "pending" || seen(a.id) || (since !== undefined && time(a.created) >= since - SLACK_MS)));
  } else if (calls.length) {
    add(calls.at(-1)!.tool, rest.filter((a) => a.status === "pending"));
  }
  for (const list of placed.values()) list.sort(byCreated);
  return placed;
}

type AgentEntry = Extract<GroupEntry, { kind: "answer" | "result" | "request" }>;
/** 别家的一条是谁说的（`<设备>/<种类>`）。 */
const speaker = (e: AgentEntry): string => (e.kind === "request" ? e.approval.agent : e.agent);
type RawEntry = { kind: "block"; key: string; block: RenderBlock } | CallEntry | ChangeEntry | AgentEntry;

/** 按顺序排出来：原来的块、改好的几项、派活和讨论那一行，后面跟它的请示、各家的回答、结论。 */
function rawEntries(blocks: readonly RenderBlock[], ctx: GroupContext): RawEntry[] {
  const calls = new Map<RenderBlock, Parsed>();
  for (const block of blocks) {
    if (block.kind !== "item" || block.item.kind !== "tool") continue;
    const call = execOf(block.item);
    if (call) calls.set(block, inspect(block.item, call, ctx));
  }
  const requests = placeRequests([...calls.values()], ctx.approvals ?? [], ctx.seen);
  const out: RawEntry[] = [];
  // 每一项改过、还算数的那几次：改回去一次，划掉最近的一次。
  const made = new Map<string, ChangeEntry[]>();
  for (const block of blocks) {
    const item = block.kind === "item" ? block.item : null;
    if (item?.kind === "text" && /^[\s。]*$/.test(item.text)) continue;
    const changes = item?.kind === "tool" ? changesOf(item) : [];
    changes.forEach(({ said, what, undo }, i) => {
      const entry: ChangeEntry = { kind: "change", key: `${item!.id}:c${i}`, said, undone: false };
      const steps = made.get(what) ?? [];
      const last = undo ? steps.pop() : undefined;
      if (last) last.undone = true;
      made.set(what, undo ? steps : [...steps, entry]);
      out.push(entry);
    });
    if (changes.length) continue;
    const parsed = calls.get(block);
    if (!parsed) {
      out.push({ kind: "block", key: block.kind === "tools" ? block.id : block.item.id, block });
      continue;
    }
    const { tool, call, state, text, talk, run } = parsed;
    out.push({
      kind: "call", key: tool.id, tool, call, state, title: execTitle(ctx.thread.items, tool, call), who: people(call, talk, run),
      raw: text && !talk && !run ? text : null, ...(run?.queued ? { note: run.queued } : {}),
    });
    for (const approval of requests.get(tool) ?? []) out.push({ kind: "request", key: `${tool.id}:q:${approval.id}`, approval });
    talk?.answers.forEach((a, i) => out.push({
      kind: "answer", key: `${tool.id}:a${i}`, agent: a.agent, model: a.model, text: a.text,
      ...(a.seconds !== undefined ? { seconds: a.seconds } : {}), ...(a.error !== undefined ? { error: a.error } : {}), ...(talk.id ? { talk: talk.id } : {}),
    }));
    if (run && run.conclusion !== undefined) out.push({ kind: "result", key: `${tool.id}:r`, agent: run.agent ?? call.targets[0]!, run, state });
  }
  return out;
}

/**
 * 一样东西在 Claude 那一段里算什么：用户消息、答完的提问、系统行、别家的话打断这一段；Claude 的话照常显示；提醒、等你批准的
 * 卡片不收；别的收进过程。答完的提问是你说的话（12-21 用户定：原位显示，不收进过程）。
 */
function role(e: RawEntry, ctx: GroupContext): "user" | "system" | "agent" | "text" | "keep" | "part" {
  if (e.kind === "answer" || e.kind === "result" || e.kind === "request") return "agent";
  if (e.kind === "change") return "keep";
  if (e.kind === "call" || e.block.kind === "tools") return "part";
  const item = e.block.item;
  if (item.kind === "user" || (item.kind === "tool" && questionRecord(item))) return "user";
  if (SYSTEM.has(item.kind)) return "system";
  if (item.kind === "text") return "text";
  if (item.kind === "remind") return "keep";
  if (item.kind === "ask") {
    const ask = ctx.thread.asks.get(item.requestId);
    // 批过的卡片等那条命令跑完才撤，先收起来；提问答完马上有结果，留着，别一点完就整个不见。
    return ask && !ask.expired && (!ask.sent || ask.kind === "question") ? "keep" : "part";
  }
  return "part";
}

const FAILED = new Set(["failed", "declined", "cancelled"]);

/**
 * 收起那一行的摘要：用了几个工具、有几条进展；问别家、派活几次（只有一家写它的名字）；被拦下、没成、排队的几次。只有思考的也写
 * “进展”。没写用哪个模型、没发出去的那次（`unsent`）算一个工具。
 */
function summarize(parts: ProcessPart[]): string {
  let tools = 0;
  let progress = 0;
  const talks: CallEntry[] = [];
  const runs: CallEntry[] = [];
  for (const p of parts) {
    if (p.kind === "call" && p.state.status === "unsent") tools += 1;
    else if (p.kind === "call") (p.call.kind === "talk" ? talks : runs).push(p);
    else if (p.block.kind === "tools") tools += p.block.tools.length;
    else if (p.block.item.kind === "tool") tools += 1;
    else if (p.block.item.kind === "progress") progress += 1;
  }
  const phrase = (calls: CallEntry[], one: (name: string) => string, many: string): string => {
    if (!calls.length) return "";
    const names = [...new Set(calls.flatMap((c) => c.who.filter((w) => w !== "auto").map(whoText)))];
    const base = names.length === 1 ? one(names[0]!) : many;
    return calls.length > 1 ? `${base} ${calls.length} 次` : base;
  };
  const said = progress ? `${progress} 条进展` : "";
  const pieces = [tools ? `用了 ${tools} 个工具` : "", said, phrase(talks, (n) => `问 ${n}`, "问别家"), phrase(runs, (n) => `派 ${n} 干活`, "派活")].filter(Boolean);
  if (progress < 2 && pieces.join() === said) return "进展";
  const all = [...talks, ...runs];
  const count = (test: (c: CallEntry) => boolean) => all.filter(test).length;
  const notes = [
    [count((c) => c.state.status === "blocked"), "被拦下"],
    [count((c) => FAILED.has(c.state.status)), "没成"],
    [count((c) => c.state.status === "queued"), "排队"],
  ].filter(([n]) => n).map(([n, what]) => `${n} 次${what}`);
  return pieces.join("，") + (notes.length ? `（${notes.join("、")}）` : "");
}

/** 那一行正在做的：在跑的派活、讨论（最后一个）优先，没有就看正在用的工具。 */
function liveOf(parts: ProcessPart[], ctx: GroupContext): ProcessLive | null {
  const call = [...parts].reverse().find((p): p is CallEntry => p.kind === "call" && isLive(p.state));
  if (call) return { kind: "call", entry: call };
  const active = ctx.thread.phase === "tool" ? ctx.thread.activeTool : undefined;
  if (!active) return null;
  for (const p of parts) {
    if (p.kind !== "block") continue;
    const tools = p.block.kind === "tools" ? p.block.tools : p.block.item.kind === "tool" ? [p.block.item] : [];
    const tool = tools.find((t) => t.id === active);
    if (tool) return { kind: "tool", tool };
  }
  return null;
}

/**
 * 收起那一行的 key：第一部分里最早的条目。不用块的 id：单个工具再来一个就合成 `g-<首个工具>` 一组，key 一变，展开着的
 * 那一行会自己合上。
 */
const firstId = (part: ProcessPart): string =>
  part.kind === "call" ? part.tool.id : part.block.kind === "tools" ? part.block.tools[0]!.id : part.block.item.id;

/** 画出来的那几轮（`groupTools` 合好的块）→ 群聊的一条条（规矩见文件开头）。 */
export function groupEntries(blocks: readonly RenderBlock[], ctx: GroupContext): GroupEntry[] {
  const out: GroupEntry[] = [];
  // 下一样 Claude 的东西前面要不要标 Claude：开头、用户消息和别家的话之后要。
  let head = true;
  // 上一句话之后跑的、还没收成一行的。
  let run: RawEntry[] = [];
  const show = (e: RawEntry) => {
    if (e.kind !== "block" && e.kind !== "change") return;
    out.push({ ...e, head });
    head = false;
  };
  const flush = () => {
    const isPart = (e: RawEntry) => role(e, ctx) === "part";
    const parts = run.filter(isPart) as ProcessPart[];
    const first = parts.length ? run.findIndex(isPart) : run.length;
    run.slice(0, first).forEach(show);
    if (parts.length) {
      const { quiet } = ctx;
      out.push({ kind: "process", key: `fold:${firstId(parts[0]!)}`, head: head && !quiet, parts, summary: summarize(parts), live: liveOf(parts, ctx), quiet });
      if (!quiet) head = false;
      run.slice(first).filter((e) => !isPart(e)).forEach(show);
    }
    run = [];
  };
  for (const e of rawEntries(blocks, ctx)) {
    const r = role(e, ctx);
    if (r === "part" || r === "keep") {
      run.push(e);
      continue;
    }
    flush();
    if (r === "text") {
      show(e);
      continue;
    }
    if (e.kind === "block") out.push({ kind: "block", key: e.key, block: e.block, head: false });
    else {
      const prev = out.at(-1);
      const said = e as AgentEntry;
      const same = prev && (prev.kind === "answer" || prev.kind === "result" || prev.kind === "request") && speaker(prev) === speaker(said);
      out.push(same ? { ...said, cont: true } : said);
    }
    if (r !== "system") head = true;
  }
  flush();
  return out;
}

/**
 * 派活结论拆成它的汇报和服务器加在后面的几行（agent-config `cc_runners.run_server`：汇报 + `\n\n---\n` + “状态：…”、
 * 把关统计、没卸掉的挂载等，一行一条）。最后一段不是以“状态：”开头的就整段算汇报（设备上的 ChatGPT 没有这几行）。
 */
export function resultParts(conclusion: string): { report: string; notes: string[] } {
  const at = conclusion.lastIndexOf("\n\n---\n");
  const tail = at < 0 ? "" : conclusion.slice(at + 6);
  if (!tail.startsWith("状态：")) return { report: conclusion, notes: [] };
  return { report: conclusion.slice(0, at).trimEnd(), notes: tail.split("\n").map((line) => line.trim()).filter(Boolean) };
}

/**
 * 输入框上面那行：这个对话里有等你点的请示（没过期的，取最早的）就说“等你批准：谁要做什么”，和 Claude 的提醒一样醒目；
 * 没有是 null。
 */
export function pendingText(approvals: readonly Approval[], now: number = Date.now()): string | null {
  const open = approvals.filter((a) => a.status === "pending" && Date.parse(a.expires) > now).sort(byCreated)[0];
  return open ? `等你批准：${requestText(open)}` : null;
}
