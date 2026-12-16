/**
 * 群聊式显示的纯逻辑（12-16「协同」放开权限，用户定；设计仓库 `plans/agents-open.md` 第 9 条和轮 2）：对话里有别家参与
 * （有一次认得出的派活或讨论）时整段按群聊显示——别家每次的话单独一条（讨论各家的回答、派活的结论、请示卡片），Claude 的
 * 那一段前面标 Claude；普通对话不变。认命令、解析输出、定状态还是 `collabSteps.ts`；组件在 `GroupMessage.tsx`。
 *
 * 规矩：
 * - Claude 那一段：用户消息、别家的话之后，Claude 的第一样东西（文字、工具、卡片、派活那一行）前面标 Claude；一轮结束、
 *   提示、出错这类系统行不标，也不打断这一段。
 * - 派活、讨论那一步是 Claude 名下的一行（`call`）；各家的回答（`answer`）、派活的结论（`result`）跟在后面各成一条。
 *   输出认不出的把原文留在那一行（`raw`，照旧能展开看，不丢内容）；排队的那句话放 `note`。
 * - 请示（`request`，服务器上的智能体拿不准、等你点的事，`cc-agents approvals`）：按派活编号放在那一行和结论之间；
 *   对不上编号的放在最后一个还在跑的派活或讨论后面（等你点的，和它开始之后定了的）；没有在跑的，还在等你点的放在最后
 *   一次派活或讨论后面（输出认不出、派活被停掉时不至于看不见）；别的不显示（旧的、看不到的那次）。
 */
import { agentName, type Approval } from "./agents.ts";
import { execContext, execOf, execState, execTitle, parseOutput, type DispatchOutput, type ExecCall, type ExecState, type TalkOutput } from "./collabSteps.ts";
import type { Item, RenderBlock, Thread, ToolItem } from "./model.ts";

/** 整个对话（不只是画出来的那几轮）里有没有一次认得出的派活或讨论：有就整段按群聊显示，翻上去也不变样。 */
export function isGroupThread(items: readonly Item[]): boolean {
  return items.some((item) => item.kind === "tool" && execOf(item) !== null);
}

export type GroupEntry =
  /** Claude 的内容和用户消息、系统行（原来的样子）；`head`：前面标 Claude。 */
  | { kind: "block"; key: string; block: RenderBlock; head: boolean }
  /** 派活、讨论那一行。 */
  | {
      kind: "call";
      key: string;
      tool: ToolItem;
      call: ExecCall;
      state: ExecState;
      title: string;
      /** 是谁（`<设备>/<种类>` 或写的种类）：输出里有就照输出，没有照命令写的；讨论 auto 还不知道是谁时是空的。 */
      who: string[];
      head: boolean;
      /** 输出认不出时的原文（展开看）；认得出或没有输出是 null。 */
      raw: string | null;
      /** 排队的那句话（什么时候作废、怎么撤销）。 */
      note?: string;
    }
  /** 讨论里一家的回答。 */
  | { kind: "answer"; key: string; agent: string; model: string; seconds?: number; error?: string; text: string; talk?: string }
  /** 派活的结论（它的汇报、把关统计）和自动核对。 */
  | { kind: "result"; key: string; agent: string; run: DispatchOutput; state: ExecState }
  /** 请示（待批准）。 */
  | { kind: "request"; key: string; approval: Approval };

export interface GroupContext {
  thread: Pick<Thread, "items" | "tasks" | "asks" | "phase">;
  /** 转后台跑的那几次读回来的输出（按输出文件）；没读到是 undefined。 */
  output?: (path: string) => string | undefined;
  /** 这个对话的待批准。 */
  approvals?: readonly Approval[];
}

/** 一轮结束、本地提示、中断、出错：不标 Claude，也不打断 Claude 那一段。 */
const SYSTEM = new Set<Item["kind"]>(["turn", "notice", "interrupted", "error"]);
/** 对不上编号、已经定了的请示，在跑的那次开始前多久以内定的也算它的（两边的时钟差一点）。 */
const SLACK_MS = 60_000;

/** 去掉讨论对象后面的 `:模型`、`@强度`，只留是谁。 */
const who = (target: string) => target.replace(/[:@].*$/, "");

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
 * 请示按派活编号对上哪一次（讨论的是 `<讨论编号>-<轮>-<序号>` 的派活记录）；对不上的交给最后一个在跑的（等你点的、它开始
 * 之后定了的），没有在跑的就把还在等你点的交给最后一次。
 */
function placeRequests(calls: Parsed[], approvals: readonly Approval[]): Map<ToolItem, Approval[]> {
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
    add(live.tool, rest.filter((a) => a.status === "pending" || (since !== undefined && time(a.created) >= since - SLACK_MS)));
  } else if (calls.length) {
    add(calls.at(-1)!.tool, rest.filter((a) => a.status === "pending"));
  }
  for (const list of placed.values()) list.sort(byCreated);
  return placed;
}

/** 画出来的那几轮（`groupTools` 合好的块）→ 群聊的一条条。 */
export function groupEntries(blocks: readonly RenderBlock[], ctx: GroupContext): GroupEntry[] {
  const calls = new Map<RenderBlock, Parsed>();
  for (const block of blocks) {
    if (block.kind !== "item" || block.item.kind !== "tool") continue;
    const call = execOf(block.item);
    if (call) calls.set(block, inspect(block.item, call, ctx));
  }
  const requests = placeRequests([...calls.values()], ctx.approvals ?? []);
  const out: GroupEntry[] = [];
  // 下一样 Claude 的东西前面要不要标 Claude：开头、用户消息和别家的话之后要。
  let head = true;
  for (const block of blocks) {
    const parsed = calls.get(block);
    if (parsed) {
      const { tool, call, state, text, talk, run } = parsed;
      out.push({
        kind: "call", key: tool.id, tool, call, state, title: execTitle(ctx.thread.items, tool, call), who: people(call, talk, run), head,
        raw: text && !talk && !run ? text : null, ...(run?.queued ? { note: run.queued } : {}),
      });
      head = false;
      const others: GroupEntry[] = (requests.get(tool) ?? []).map((approval) => ({ kind: "request", key: `${tool.id}:q:${approval.id}`, approval }));
      talk?.answers.forEach((a, i) => others.push({
        kind: "answer", key: `${tool.id}:a${i}`, agent: a.agent, model: a.model, text: a.text,
        ...(a.seconds !== undefined ? { seconds: a.seconds } : {}), ...(a.error !== undefined ? { error: a.error } : {}), ...(talk.id ? { talk: talk.id } : {}),
      }));
      if (run && run.conclusion !== undefined) others.push({ kind: "result", key: `${tool.id}:r`, agent: run.agent ?? call.targets[0]!, run, state });
      out.push(...others);
      if (others.length) head = true;
      continue;
    }
    const item = block.kind === "item" ? block.item : null;
    const key = block.kind === "tools" ? block.id : block.item.id;
    if (item?.kind === "user") {
      out.push({ kind: "block", key, block, head: false });
      head = true;
    } else if (item && SYSTEM.has(item.kind)) {
      out.push({ kind: "block", key, block, head: false });
    } else {
      out.push({ kind: "block", key, block, head });
      head = false;
    }
  }
  return out;
}

/**
 * 派活结论拆成它的汇报和服务器加在后面的几行（agent-config `cc_runners.run_server`：汇报 + `\n\n---\n` + “状态：…”、
 * 把关统计、没卸掉的挂载等，一行一条）。最后一段不是以“状态：”开头的就整段算汇报（设备上的 codex 没有这几行）。
 */
export function resultParts(conclusion: string): { report: string; notes: string[] } {
  const at = conclusion.lastIndexOf("\n\n---\n");
  const tail = at < 0 ? "" : conclusion.slice(at + 6);
  if (!tail.startsWith("状态：")) return { report: conclusion, notes: [] };
  return { report: conclusion.slice(0, at).trimEnd(), notes: tail.split("\n").map((line) => line.trim()).filter(Boolean) };
}

/** 请示里的命令在一行里最多写这么多字。 */
const WHAT_MAX = 60;

/**
 * 输入框上面那行：这个对话里有等你点的请示（没过期的，取最早的）就说“等你批准：谁要做什么”，和 Claude 的提醒一样醒目；
 * 没有是 null。
 */
export function pendingText(approvals: readonly Approval[], now: number = Date.now()): string | null {
  const open = approvals.filter((a) => a.status === "pending" && Date.parse(a.expires) > now).sort(byCreated)[0];
  if (!open) return null;
  const what = open.what.length > WHAT_MAX ? `${open.what.slice(0, WHAT_MAX)}…` : open.what;
  const name = agentName(open.agent.slice(open.agent.lastIndexOf("/") + 1));
  return `等你批准：${name} 要${open.where === "box" ? "在服务器的沙箱里做" : "在电脑上执行"} ${what}`;
}
