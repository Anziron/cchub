/**
 * Claude 的提醒（`PushNotification`：要你动手、它在等）什么时候算完。12-26 用户提：做完了要显示完成，不能一直亮着。
 * 事件由 `model.ts` 喂进来，这里只定规矩：
 *
 * - 亮着（`waiting`）：在等你。
 * - 已完成（`done`）：提醒之后 Claude 在后台放了一条命令等你做完（`waiter`），它等到了。这类命令多半写成“最多查 180 次，没等到就
 *   打印 TIMEOUT”，没等到也正常退出，所以不看退出码，看 Claude 读到的输出（Monitor 的通知里就带着）。
 * - 已回复（`replied`）：你答了它的提问，或者发了消息。
 * - 提醒过你（`past`）：说不准你做没做——Claude 去做了别的、接着往下说了，等的那条命令没等到（超时、被停掉），又发了新的
 *   提醒，被你打断，或进程没了。不写“已完成”，免得没做也说做了。
 *
 * 有命令在等的只看那条命令：等的时候 Claude 说别的、你发消息、一轮结束，都还算在等你。
 */
import { questionRecord } from "./answers.ts";
import type { Task, Thread, ToolItem } from "./model.ts";

export type ReminderState = "waiting" | "done" | "replied" | "past";

/** 还亮着的一条提醒。 */
export interface OpenReminder {
  /** 工具调用 ID，也是对话里那一条的 ID。 */
  id: string;
  text: string;
  /** 在后台等你做完的那条命令（工具调用 ID）。 */
  waiter?: string;
  /** 那条命令里写的、没等到时打印的话；看不出来就没有。 */
  giveUp?: string;
  /** 它已经正常退出（任务 ID），等到没等到要看它的输出。 */
  ended?: string;
  /** 提醒之后又有工具跑完、后台任务报了结果：Claude 再说话就是接着往下做了。 */
  moved?: boolean;
  /** 那一轮已经结束：对话里照样亮着，侧栏和状态行不再说“等你”（有命令在等的除外）。 */
  idle?: boolean;
}

type Host = Pick<Thread, "items" | "tasks" | "reminders" | "reminder">;

/** 侧栏和状态行说的那一条：最近的、还在等你的。 */
function refresh(thread: Host): void {
  thread.reminder = thread.reminders.filter((r) => !r.ended && (r.waiter || !r.idle)).at(-1)?.text;
}

/** 选中的几条有了结果，不再亮着。 */
function settle(thread: Host, state: Exclude<ReminderState, "waiting">, over: (r: OpenReminder) => boolean): void {
  const ids = new Set(thread.reminders.filter(over).map((r) => r.id));
  if (!ids.size) return;
  thread.items = thread.items.map((item) => (item.kind === "remind" && ids.has(item.id) ? { ...item, state } : item));
  thread.reminders = thread.reminders.filter((r) => !ids.has(r.id));
  refresh(thread);
}

const unattended = (r: OpenReminder) => !r.waiter || !!r.ended;

/** 等你的命令里没等到时打印的那句：`echo TIMEOUT`、`echo "超时：…"`。 */
const GIVE_UP = /\becho\s+(?:-\w+\s+)?["']?([^"'$;&|\n]*(?:time[d-]?\s?out|超时|没等到)[^"'$;&|\n]*)/i;

/** 看到了那条命令的输出：有一行是没等到的话（命令里写的那句，或开头就是“超时”一类），就是没等到。 */
function read(thread: Host, r: OpenReminder, output: string): void {
  const late = output.split("\n").some((line) => /^\s*(?:time[d-]?\s?out\b|超时|没等到)/i.test(line) || (!!r.giveUp && line.trimStart().startsWith(r.giveUp)));
  settle(thread, late ? "past" : "done", (x) => x === r);
}

/** 那条命令退出了，Claude 没看输出就往下做了：写明没等到会打印什么的说不准，没写的就当等到了。 */
function unread(thread: Host, over: (r: OpenReminder) => boolean): void {
  settle(thread, "past", (r) => !!r.ended && !!r.giveUp && over(r));
  settle(thread, "done", (r) => !!r.ended && over(r));
}

/** 新的一条提醒。前面没有命令在等的不再亮：这一条多半是接着它说的。 */
export function remind(thread: Host, id: string, text: string): void {
  if (thread.items.some((item) => item.kind === "remind" && item.id === id)) return;
  unread(thread, () => true);
  settle(thread, "past", unattended);
  thread.items.push({ kind: "remind", id, text, state: "waiting" });
  thread.reminders.push({ id, text });
  refresh(thread);
}

/**
 * 是不是放到后台等你做完的命令：Monitor（整场盯着的不算），或说明、命令里看得出在等的后台 Bash。后台编译、跑测试不算：
 * 它们跑完不等于你做完了。
 */
function waits({ name, input }: ToolItem): boolean {
  if (name === "Monitor") return input.persistent !== true;
  return name === "Bash" && input.run_in_background === true && /等|wait|until|while|sleep|poll/i.test(`${input.description ?? ""}\n${input.command ?? ""}`);
}

/** Claude 用了工具：提醒之后第一条在后台等着的命令，就是在等你做完。 */
export function toolStarted(thread: Host, tool: ToolItem): void {
  const last = thread.reminders.at(-1);
  if (!last || last.waiter || !waits(tool)) return;
  last.waiter = tool.id;
  last.giveUp = GIVE_UP.exec(String(tool.input.command ?? ""))?.[1]!.trim();
  refresh(thread);
}

/** 工具有了结果。 */
export function toolEnded(thread: Host, tool: ToolItem): void {
  if (!thread.reminders.length) return;
  const asked = questionRecord(tool)?.status;
  if (asked === "answered" || asked === "replied") settle(thread, "replied", unattended);
  else if (asked === "skipped") settle(thread, "past", unattended);
  // 等着的那条命令没跑起来（被拦下、参数不对）：当没有它。
  if (tool.isError) for (const r of thread.reminders) if (r.waiter === tool.id) r.waiter = undefined;
  // 它读了那条命令的输出（`cat …/tasks/<任务>.output`、Read、TaskOutput）。没读成的不算。
  const input = JSON.stringify(tool.input);
  for (const r of [...thread.reminders]) if (r.ended && !tool.isError && input.includes(r.ended)) read(thread, r, tool.result ?? "");
  for (const r of thread.reminders) r.moved = true;
  refresh(thread);
}

/** 后台任务的通知进了对话。Monitor 的带着它最后打印的话；别的算又发生了一件事。 */
export function taskReported(thread: Host, notice: string): void {
  const event = /<event>([\s\S]*?)<\/event>/.exec(notice)?.[1];
  for (const r of [...thread.reminders]) {
    if (!r.ended) r.moved = true;
    else if (event !== undefined && notice.includes(r.ended)) read(thread, r, event);
  }
}

/** 后台任务有了结局。在等你的那条命令失败、被停掉，说不准你做没做；正常退出的，等看到它的输出再定。 */
export function taskEnded(thread: Host, task: Task): void {
  if (!task.toolUseId) return;
  if (task.status !== "completed") return settle(thread, "past", (r) => r.waiter === task.toolUseId);
  for (const r of thread.reminders) if (r.waiter === task.toolUseId) Object.assign(r, { ended: task.id, moved: false });
  refresh(thread);
}

/** Claude 说了话（正文或进展）。提醒之后还没发生别的事，说的是这条提醒本身（“等你登录”），不算往下做。 */
export function claudeSpoke(thread: Host): void {
  unread(thread, (r) => !!r.moved);
  settle(thread, "past", (r) => unattended(r) && !!r.moved);
}

/** 你发了消息。 */
export function userSpoke(thread: Host): void {
  settle(thread, "replied", unattended);
}

/** 一轮结束。你自己打断的不再亮；在等的那条命令其实没在跑的（日志里没有它的任务）当没有它。 */
export function turnEnded(thread: Host, interrupted: boolean): void {
  if (!thread.reminders.length) return;
  // 刚退出、还没做别的就结束了这一轮的先不管：通知会再叫醒它。
  unread(thread, (r) => !!r.moved);
  const running = new Set([...thread.tasks.values()].filter((task) => task.status === "running").map((task) => task.toolUseId));
  for (const r of thread.reminders) {
    r.idle = true;
    if (!r.ended && !running.has(r.waiter)) r.waiter = undefined;
  }
  if (interrupted) settle(thread, "past", unattended);
  refresh(thread);
}

/** 进程没了，等着的命令也停了。 */
export function processEnded(thread: Host): void {
  unread(thread, () => true);
  settle(thread, "past", () => true);
}
