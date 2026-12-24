/**
 * 对话里 Claude 派活（`cc-exec run`）、找人讨论（`cc-exec ask`）的那一步单独成块（「协同」C，12-15 用户定；设计仓库
 * `plans/agents-collab.md`）：认命令、解析两种输出、定状态、取标题。纯逻辑，测试 `web/test/collabSteps.test.ts`。
 * 只用前端已有的数据（命令、工具结果、后台任务的状态和输出），不改 hubd、cc-exec 的输出格式；输出的样子照 agent-config 的
 * `server/bin/cc-exec`（`dispatch`、`cmd_ask`）。组件在 `CollabStep.tsx`。
 */

import { agentBrand, refOf } from "./agents.ts";
import { REPLY_PREFIX } from "./answers.ts";
import type { Item, Task, Thread, ToolItem } from "./model.ts";

// 和服务器上把关的钩子（agent-config 的 dispatch-gate.py）同一套：命令前面可以带路径、引号（`bash -c '…'`）、`timeout`、
// 环境变量；heredoc 的正文是写进文件的文字，不算。设备页“等你批准的派活”（`agentsBrief.ts` 的 `dispatchText`）也用 `execCall`。
const AT_COMMAND = String.raw`(?:^|[\s;&|(])["']?(?:[^\s;&|()"']*/)?`;
export const CODEX_RO_COMMAND = new RegExp(AT_COMMAND + String.raw`botctl["']?\s+codex-ro\b`);
const HEREDOC = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/;

/** 去掉 heredoc 的正文（同钩子的 `command_lines`）。 */
export function withoutHeredocs(command: string): string {
  const lines: string[] = [];
  let end: string | null = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    lines.push(line);
    end = HEREDOC.exec(line)?.[1] ?? null;
  }
  return lines.join("\n");
}

/** 一次派活或讨论：照命令里写的。 */
export interface ExecCall {
  kind: "dispatch" | "talk";
  /**
   * 派活是写的智能体（种类、别名（gemini）、`<设备>/<种类>` 或 `auto`）；讨论是写的对象
   * （`auto`、种类、`<设备>/<种类>`，可带 `:模型`、`@强度`）。
   */
  targets: string[];
  /** 派活：只读调查 / 改代码（新写法按 `--tier`，read 是只读，别的和没写都是改代码）。 */
  mode?: "ro" | "rw";
  /** 派活写了的权限档（`--tier`）。 */
  tier?: string;
  /** 任务单 / 问题文件。 */
  file: string;
  /** 追问：接着哪一次讨论。 */
  follow?: string;
}

const EXEC_AT = new RegExp(AT_COMMAND + String.raw`cc-exec["']?\s+(run|ask)(?=[\s"']|$)`, "g");

/**
 * `cc-exec run|ask` 后面的参数：到换行、管道、重定向、`;`、`&&` 为止；引号里的空格不拆开，行尾 `\` 续到下一行。
 * 没配对的引号（`bash -c '… t.md'` 收尾那个）当参数结束。
 */
function argsOf(rest: string): string[] {
  const text = rest.replace(/\\\r?\n/g, " ");
  const args: string[] = [];
  let arg = "";
  let has = false;
  const flush = () => {
    if (has) args.push(arg);
    arg = "";
    has = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      if (close < 0) break;
      arg += text.slice(i + 1, close);
      has = true;
      i = close;
    } else if (c === " " || c === "\t") flush();
    else if ("\n;&|<>()".includes(c)) {
      // `2>&1` 这类重定向前面的数字不是参数。
      if ((c === ">" || c === "<") && /^\d+$/.test(arg)) has = false;
      break;
    } else {
      arg += c;
      has = true;
    }
  }
  flush();
  return args;
}

/** 取出带值的选项，剩下按位置的参数。 */
function options(args: string[], names: string[]): { positional: string[]; values: Map<string, string> } {
  const positional: string[] = [];
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (names.includes(arg) && i + 1 < args.length) values.set(arg, args[++i]!);
    else positional.push(arg);
  }
  return { positional, values };
}

/**
 * 这条命令是不是一次派活或讨论（成块显示）：是就照命令拆开，不是返回 null（照普通命令显示）。只查用法（`--help`、`-h`）、
 * 一条命令里跑了两次以上、参数不全的都不算。
 */
export function execCall(command: string): ExecCall | null {
  const text = withoutHeredocs(command);
  const found = [...text.matchAll(EXEC_AT)];
  if (found.length !== 1) return null;
  const match = found[0]!;
  const args = argsOf(text.slice(match.index + match[0].length));
  if (args.some((arg) => arg === "--help" || arg === "-h")) return null;
  if (match[1] === "run") {
    const { positional, values } = options(args, ["-m", "-e", "-t", "--tier", "--type"]);
    const tier = values.get("--tier");
    const written = tier ? { tier } : {};
    if (positional.length === 3) {
      // 设备上的 ChatGPT 还有一种写法：`cc-exec run chatgpt ro|rw <任务单>`（12-24 前的旧对话里写的是 codex）。
      const [exec, mode, file] = positional;
      if (!exec || agentBrand(exec) !== "chatgpt" || (mode !== "ro" && mode !== "rw") || !file) return null;
      return { kind: "dispatch", targets: [exec], mode, file, ...written };
    }
    // 新写法（12-16）：`cc-exec run <智能体|auto> <任务单>`，第二个不能是 ro / rw（那是旧写法缺了任务单）。
    const [target, file] = positional;
    if (positional.length !== 2 || !target || !file || target.startsWith("-") || file === "ro" || file === "rw") return null;
    return { kind: "dispatch", targets: [target], mode: tier === "read" ? "ro" : "rw", file, ...written };
  }
  const { positional, values } = options(args, ["--follow", "--timeout"]);
  const [targets, file] = positional;
  if (!targets || !file || positional.length !== 2) return null;
  const follow = values.get("--follow");
  return { kind: "talk", targets: targets.split(",").filter(Boolean), file, ...(follow ? { follow } : {}) };
}

/** 讨论里一家的回答：答了是原话和用时，没答出来是原因。 */
export interface TalkAnswer {
  /** `<设备>/<种类>`。 */
  agent: string;
  /** 括号里的模型和强度（“gpt-6.1-sol / low”“默认模型”）。 */
  model: string;
  seconds?: number;
  error?: string;
  text: string;
}

export interface TalkOutput {
  /** 讨论编号（`t-…`），追问和看原话用。 */
  id?: string;
  round?: number;
  /** 问了谁（第一行）；开头被截掉时是空的。 */
  asked: string[];
  answers: TalkAnswer[];
}

const TALK_HEAD = /^讨论 (t-\d{8}-\d{6}-[0-9a-f]{6}) 第 (\d+) 轮：问 (.+?)（[^（）]*）\s*$/m;
const TALK_FOOT = /^讨论编号 (t-\d{8}-\d{6}-[0-9a-f]{6})。/m;
/** 一家的那一段：`==== <设备>/<种类>（模型），用时 N 秒 ====` 或 `==== <设备>/<种类>（模型） ✗ 原因 ====`。 */
const TALK_SECTION = /^==== (\S+?)（([^（）]*)）(?:，用时 (\d+) 秒| ✗ (.*?)) ====$/;

/** `cc-exec ask` 的输出（见 cc-exec 的 `cmd_ask`）：认不出是讨论的返回 null。 */
export function parseTalk(output: string): TalkOutput | null {
  const head = TALK_HEAD.exec(output);
  const foot = TALK_FOOT.exec(output);
  const answers: TalkAnswer[] = [];
  let current: TalkAnswer | null = null;
  let body: string[] = [];
  const close = () => {
    if (current) answers.push({ ...current, text: body.join("\n").trim() });
    current = null;
    body = [];
  };
  for (const line of output.split("\n")) {
    const section = TALK_SECTION.exec(line);
    if (section) {
      close();
      current = { agent: refOf(section[1]!), model: section[2]!, ...(section[3] ? { seconds: Number(section[3]) } : { error: section[4] || "没答出来" }), text: "" };
    } else if (TALK_FOOT.test(line)) close();
    else if (current) body.push(line);
  }
  close();
  if (!head && !answers.length) return null;
  const id = head?.[1] ?? foot?.[1];
  return {
    ...(id ? { id } : {}),
    ...(head ? { round: Number(head[2]) } : {}),
    asked: head ? head[3]!.split("、").filter(Boolean).map(refOf) : [],
    answers,
  };
}

/** 一次派活的输出（见 cc-exec 的 `dispatch`）。 */
export interface DispatchOutput {
  /** 派活编号，审查（`cc-exec review`）用。 */
  id?: string;
  /** 干活的是谁（`<设备>/<种类>`）：服务器上的智能体（12-16）是 `server/<种类>`，设备上的是项目那台的。 */
  agent?: string;
  /** 项目在哪台电脑上。 */
  device?: string;
  exec?: string;
  /** 括号里怎么跑的：“只读，每条命令逐条把关，gpt-6.1-sol / high”。 */
  how?: string;
  seconds?: number;
  /** 执行器自己的退出码（130 是被停掉）。 */
  code?: number;
  /** 执行器的结论（它最后的汇报）。 */
  conclusion?: string;
  /** 自动核对：改了哪些文件、有没有出范围、重跑的命令。 */
  check?: string;
  verdict?: "pass" | "problems";
  /** 设备离线、排进了队列：那一整句（什么时候作废、怎么撤销）。 */
  queued?: string;
}

const RUN_START = /^\[[\d:]+\] 在 (\S+) 上运行 (\S+?)（(.*)），派活编号 ([\w-]+)，日志 /m;
const SERVER_HOW = "在服务器的沙箱里";
const RUN_END = /^\[[\d:]+\] 结束，用时 (\d+) 秒，退出码 (-?\d+)$/m;
const RUN_QUEUED = /^(\S+) 离线，这次没跑：已排队，派活编号 ([\w-]+)。.*$/m;
const RUN_VERDICT = /^核对结果：(通过|有问题)/;
const RUN_FOOT = /^派活编号 ([\w-]+)：审查完运行/;

/** `cc-exec run` 的输出：认不出是派活的返回 null。 */
export function parseDispatch(output: string): DispatchOutput | null {
  const queued = RUN_QUEUED.exec(output);
  if (queued) return { id: queued[2]!, device: queued[1]!, queued: queued[0] };
  const start = RUN_START.exec(output);
  const end = RUN_END.exec(output);
  // 结论、自动核对两段：从各自的标题行到下一段或“核对结果：”为止。
  const parts = new Map<string, string[]>();
  let part: string[] | null = null;
  let verdict: DispatchOutput["verdict"];
  let id = start?.[4];
  for (const line of output.split("\n")) {
    if (line === "==== 结论 ====" || line === "==== 自动核对 ====") {
      part = [];
      parts.set(line, part);
      continue;
    }
    const v = RUN_VERDICT.exec(line);
    const foot = RUN_FOOT.exec(line);
    if (v) verdict = v[1] === "通过" ? "pass" : "problems";
    if (foot) id = id ?? foot[1];
    if (v || foot) part = null;
    else part?.push(line);
  }
  const conclusion = parts.get("==== 结论 ====")?.join("\n").trim();
  const check = parts.get("==== 自动核对 ====")?.join("\n").trim();
  if (!start && conclusion === undefined && !verdict) return null;
  // 服务器上的智能体：括号里以“在服务器的沙箱里”开头（cc-exec 的 `dispatch`）。
  const exec = start && refOf(start[2]!);
  const agent = start ? `${start[3]!.startsWith(SERVER_HOW) ? "server" : start[1]!}/${exec}` : undefined;
  return {
    ...(id ? { id } : {}),
    ...(start && exec ? { agent, device: start[1]!, exec, how: start[3]! } : {}),
    ...(end ? { seconds: Number(end[1]), code: Number(end[2]) } : {}),
    ...(conclusion !== undefined ? { conclusion } : {}),
    ...(check !== undefined ? { check } : {}),
    ...(verdict ? { verdict } : {}),
  };
}

export type ExecStatus = "approval" | "declined" | "blocked" | "running" | "background" | "queued" | "done" | "problems" | "cancelled" | "failed" | "unsent" | "unknown";

/** 这一块现在怎样：一行上写的状态，展开时看什么。 */
export interface ExecState {
  status: ExecStatus;
  label: string;
  /** 在做的开始时间（读秒用），不知道时没有。 */
  since?: number;
  /** 被拦下、没批准、失败的原因（一行）。 */
  reason?: string;
  /** 转到后台跑的：输出文件（展开时找 hubd 读）。 */
  outputPath?: string;
  /** 前台跑完的输出（去掉 CLI 加的 “Exit code N” 那一行）。 */
  output?: string;
}

export interface ExecContext {
  /** CLI 的任务事件记下的这次调用（前台、后台的 Bash 都有）：转后台的看它的状态和退出码。 */
  task?: Pick<Task, "status" | "backgrounded"> & Partial<Pick<Task, "summary" | "startedAt" | "outputFile">>;
  /** 有一张没回答的审批卡片等着它。 */
  asking?: boolean;
  /** 还在跑（`execContext` 判断）：还没结果的调用才算在做。 */
  live?: boolean;
  /** 转后台跑的、已经读回来的输出：退出码说不全时按它补判。 */
  output?: string;
}

/**
 * 从会话里找这次调用的任务和审批卡片，判断它是不是还在跑：有任务事件的看任务（前台、后台的 Bash 都有；进程结束时
 * 还在跑的被标成停了），没有的看它后面有没有一轮结束的标记。不按“后面有没有用户消息”判断：一轮中途插进来的话也在后面。
 */
export function execContext(thread: Pick<Thread, "items" | "tasks" | "asks" | "phase">, tool: ToolItem, output?: string): ExecContext {
  let task: Task | undefined;
  for (const t of thread.tasks.values()) if (t.toolUseId === tool.id) task = t;
  let asking = false;
  for (const ask of thread.asks.values()) if (ask.toolUseId === tool.id && !ask.sent && !ask.expired) asking = true;
  let live = false;
  if (tool.result === undefined && thread.phase !== "idle") {
    if (task) live = task.status === "running";
    else {
      const at = thread.items.indexOf(tool);
      live = at >= 0 && !thread.items.some((item, i) => i > at && item.kind === "turn");
    }
  }
  return { ...(task ? { task } : {}), asking, live, ...(output !== undefined ? { output } : {}) };
}

const HOOK_ERROR = /^PreToolUse:Bash hook error:\s*(?:\[[^\]]*\]:\s*)?/;
const DECLINED = /^(The user doesn't want|用户)/;
const STOPPED = /stopped while running|interrupted/i;
const REPLY = new RegExp(`^${REPLY_PREFIX}`);
const IN_BACKGROUND = /^Command (?:running in background with ID|did not complete within .*moved to the background)/;
const OUTPUT_FILE = /\/tmp\/claude-[^\s"']+\/tasks\/[^\s"']+\.output/;
const EXIT_LINE = /^Exit code (-?\d+)\n?/;
/**
 * Claude 没写用哪个模型（或写了没有的），cc-exec 什么都没发、把能选的列给它（12-22，agent-config 的 `lib/cc_models.py`）：
 * 它看了再发一次，这次不算问过，也不算没成。冒号后面那句是缺什么。
 */
const UNSENT = /^cc-exec: 这次什么都没发出去：(.+?)。/m;

/** 按退出码（见 cc-exec：3 核对有问题、4 排进队列、130 / 143 被停掉）。 */
function byCode(call: ExecCall, code: number): Pick<ExecState, "status" | "label"> {
  const talk = call.kind === "talk";
  if (code === 0) return { status: "done", label: talk ? "答了" : "做完" };
  if (code === 130 || code === 143) return { status: "cancelled", label: "中断了" };
  if (!talk && code === 3) return { status: "problems", label: "核对有问题" };
  if (!talk && code === 4) return { status: "queued", label: "排队" };
  return { status: "failed", label: "失败" };
}

const talkCache = new Map<string, TalkOutput | null>();
const runCache = new Map<string, DispatchOutput | null>();
/** 解析过的输出最多记这么多份（界面每次画都要问，输出最长 64KB）。 */
const PARSED_MAX = 64;

function cached<T>(cache: Map<string, T>, text: string, parse: (text: string) => T): T {
  if (cache.has(text)) return cache.get(text)!;
  const value = parse(text);
  cache.set(text, value);
  for (const old of cache.keys()) {
    if (cache.size <= PARSED_MAX) break;
    cache.delete(old);
  }
  return value;
}

/** 按这次调用的种类解析输出（记住最近解析过的）；认不出是 null。 */
export function parseOutput(call: ExecCall, text: string): { talk: TalkOutput | null; run: DispatchOutput | null } {
  return call.kind === "talk" ? { talk: cached(talkCache, text, parseTalk), run: null } : { talk: null, run: cached(runCache, text, parseDispatch) };
}

/**
 * 退出码说不全的按输出补判：命令后面接了管道（`| tail`）时退出码是管道最后一个命令的 0；讨论一家都没答出来（cc-exec 退出码 1，
 * 别的错也是 1）要从输出里认。
 */
function refine(call: ExecCall, state: Pick<ExecState, "status" | "label">, output: string | undefined): Pick<ExecState, "status" | "label"> {
  if (!output || (state.status !== "done" && state.status !== "failed")) return state;
  if (UNSENT.test(output)) return { status: "unsent", label: "没发" };
  const { talk, run } = parseOutput(call, output);
  if (talk) return talk.answers.length && talk.answers.every((a) => a.error !== undefined) ? { status: "failed", label: "都没答出来" } : state;
  // 退出码是 0（接了管道）、输出却既不是讨论也不是派活的结果，也没有编号（开头被截掉的结果总留着编号那一行）：是 cc-exec 报错。
  if (!run) return state.status === "done" && output.trim() && !NUMBERED.test(output) ? { status: "failed", label: "失败" } : state;
  if (state.status !== "done") return state;
  if (run.queued) return { status: "queued", label: "排队" };
  if (run.verdict === "problems") return { status: "problems", label: "核对有问题" };
  if (run.code === 130 || run.code === 143) return { status: "cancelled", label: "中断了" };
  return state;
}

const firstLine = (text: string): string => text.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
/** 讨论、派活的输出里总有的编号那一行（cc-exec 的结尾）。 */
const NUMBERED = /^(?:讨论编号 t-|派活编号 )/m;

/** 这一块的状态：看工具结果（前台）或后台任务（转后台的），还没结果时看审批卡片和这一轮在不在进行。 */
export function execState(call: ExecCall, tool: Pick<ToolItem, "result" | "isError" | "blocked">, ctx: ExecContext = {}): ExecState {
  const { task } = ctx;
  if (ctx.asking) return { status: "approval", label: "等你批准" };
  const result = tool.result;
  if (result === undefined) {
    if (!ctx.live) return { status: "unknown", label: "没有结果" };
    return { status: "running", label: call.kind === "talk" ? "在问" : "在做", ...(task?.startedAt ? { since: task.startedAt } : {}) };
  }
  const hook = HOOK_ERROR.exec(result);
  if (tool.blocked || hook) return { status: "blocked", label: "被拦下", reason: firstLine(hook ? result.slice(hook[0].length) : result) };
  if (tool.isError && DECLINED.test(result)) {
    // 你在卡片下面回的话可能带任何字，先认它，再看是不是跑着被停掉的。
    const reply = REPLY.exec(result);
    if (reply) return { status: "declined", label: "没批准", reason: `你回复：${firstLine(result.slice(reply[0].length))}` };
    if (STOPPED.test(result)) return { status: "cancelled", label: "中断了" };
    return { status: "declined", label: "没批准" };
  }
  if (IN_BACKGROUND.test(result)) {
    const path = task?.outputFile || OUTPUT_FILE.exec(result)?.[0];
    const where = path ? { outputPath: path } : {};
    if (!task) return { status: "background", label: "转到后台跑了", ...where };
    if (task.status === "running") return { status: "running", label: call.kind === "talk" ? "在问" : "在做", ...(task.startedAt ? { since: task.startedAt } : {}), ...where };
    if (task.status === "stopped") return { status: "cancelled", label: "中断了", ...where };
    const code = /exit code (-?\d+)/.exec(task.summary ?? "");
    return { ...refine(call, byCode(call, code ? Number(code[1]) : task.status === "completed" ? 0 : 1), ctx.output), ...where };
  }
  const exit = tool.isError ? EXIT_LINE.exec(result) : null;
  const output = exit ? result.slice(exit[0].length) : result;
  const state = refine(call, byCode(call, exit ? Number(exit[1]) : tool.isError ? 1 : 0), output);
  // 认不出的失败（用法错、找不到任务文件）写第一行原因；认得出的（讨论、派活的输出）展开看。
  const parsed = parseOutput(call, output);
  const known = parsed.talk ?? parsed.run;
  const reason = state.status === "unsent" ? UNSENT.exec(output)?.[1] : state.status === "failed" && !known ? firstLine(output) : undefined;
  return { ...state, ...(reason !== undefined ? { reason } : {}), output };
}

/** 标题最长这么多字，再长截断。 */
const TITLE_MAX = 80;
/** 一行里 heredoc 写进的文件：`cat > 文件 <<EOF`、`cat <<EOF > 文件`、`tee 文件 <<EOF`。 */
const HEREDOC_TARGET = /(?:>\s*|\btee\s+(?:-a\s+)?)(["']?)([^\s"'<>;&|()]+)\1/;

const norm = (path: string): string => path.replace(/\\/g, "/").replace(/^\.\//, "");
/** 两种写法指的是不是同一个文件：一样，或者一个是另一个的结尾（任务单相对项目根目录，Write 是绝对路径）。 */
const samePath = (a: string, b: string): boolean => {
  const x = norm(a);
  const y = norm(b);
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
};

/** 命令里 heredoc 写进 `file` 的正文，没有返回 null（同一条命令写了几次取最后一次）。 */
function heredocInto(command: string, file: string): string | null {
  let found: string | null = null;
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const end = HEREDOC.exec(lines[i]!)?.[1];
    if (!end) continue;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j]!.trim() !== end; j++) body.push(lines[j]!);
    const target = HEREDOC_TARGET.exec(lines[i]!.replace(/<<-?\s*['"]?\w+['"]?/, ""))?.[2];
    if (target && samePath(target, file)) found = body.join("\n");
    i = j;
  }
  return found;
}

/** 写进 `file` 的内容：这次调用之前最近的 `Write`，或命令里的 heredoc（包括这条命令自己）。 */
function writtenText(items: readonly Item[], tool: ToolItem, file: string): string | null {
  const at = items.indexOf(tool);
  for (let i = at < 0 ? items.length - 1 : at; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== "tool" || item.isError) continue;
    if (item.name === "Write" && typeof item.input.file_path === "string" && typeof item.input.content === "string" && samePath(item.input.file_path, file)) return item.input.content;
    if (item.name === "Bash" && typeof item.input.command === "string") {
      const text = heredocInto(item.input.command, file);
      if (text !== null) return text;
    }
  }
  return null;
}

const parsed = new WeakMap<object, ExecCall | null>();

/** 这个工具调用是不是一次派活或讨论（`groupTools` 和界面每次画都问，按调用的 input 记住结果：input 不会原地改）。 */
export function execOf(tool: Pick<ToolItem, "name" | "input">): ExecCall | null {
  if (tool.name !== "Bash" || typeof tool.input.command !== "string") return null;
  let call = parsed.get(tool.input);
  if (call === undefined) {
    call = execCall(tool.input.command);
    parsed.set(tool.input, call);
  }
  return call;
}

/** 改好了智能体的一项（设置、一条记忆）：智能体页的对话里显示成“✓ …”（`plans/agent-tune.md`）。 */
export interface AgentChange {
  /** 改成了什么，服务器写好的那句。 */
  said: string;
  /** 是哪一项、哪条记忆：后面又把它改回去、忘掉的，前面那条划掉。 */
  what: string;
  /** 这一步就是改回去、忘掉。 */
  undo: boolean;
}

function parseChanges(output: string): AgentChange[] {
  return output.split("\n").flatMap((line) => {
    try {
      const { said, path, dry } = JSON.parse(line);
      if (typeof said !== "string" || dry) return [];
      const note = /^(记住|忘掉)：(.*)$/.exec(said);
      return [{ said, what: note ? `记忆：${note[2]}` : String(path ?? said), undo: note?.[1] === "忘掉" }];
    } catch {
      return [];
    }
  });
}

const changeCache = new Map<string, AgentChange[]>();

/** 这一步改好了哪几项：`cc-agents set / memory / unlock / revert` 的输出，一行一项，带 `said`；试算（`--dry-run`）的不算。 */
export function changesOf(tool: Pick<ToolItem, "name" | "input" | "result">): AgentChange[] {
  const { command } = tool.input;
  if (tool.name !== "Bash" || typeof command !== "string" || !command.includes("cc-agents") || !tool.result?.includes('"said"')) return [];
  const changes = cached(changeCache, tool.result, parseChanges);
  // `revert` 的输出和 `set` 一样，只能看命令。
  return command.includes("cc-agents revert") ? changes.map((c) => ({ ...c, undo: true })) : changes;
}

/** 一行上写的“问了什么 / 派了什么活”：任务单、问题文件的第一行（去掉标题的 #），找不到用文件名；追问前面加“追问：”。 */
export function execTitle(items: readonly Item[], tool: ToolItem, call: ExecCall): string {
  const text = writtenText(items, tool, call.file);
  const first = text === null ? "" : firstLine(text).replace(/^#+\s*/, "");
  const name = first || norm(call.file).split("/").pop() || call.file;
  const title = name.length > TITLE_MAX ? `${name.slice(0, TITLE_MAX)}…` : name;
  return call.follow ? `追问：${title}` : title;
}
