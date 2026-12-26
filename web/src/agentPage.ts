/**
 * 智能体页的纯逻辑（用户 12-22 定：一页像一个角色，要调整就在右边它自己的对话里说；设计仓库 `plans/agent-tune.md`）：
 * 专属对话怎么认、状态行、建议句、中间五行。组件在 `AgentPage.tsx`。
 */
import { agentName, refOf, taskTitle, type AgentInfo, type LogRecord } from "./agents.ts";
import { execContext, execOf, execState } from "./collabSteps.ts";
import { pauseView } from "./managed.ts";
import type { Thread } from "./model.ts";
import { sortKey, type RowSession } from "./sidebar.ts";

/**
 * 专属对话是普通的 Claude 会话，只靠编号认：`ag_<设备>_<种类>_<开始时间，毫秒的 36 进制>`。服务器认同一种写法（agent-config 的
 * `cc_names.own_chat`：「协同」固定只用它、钩子给技能 `tune-agent`）；设备名、种类里没有 `_`。
 */
export const ownChatId = (key: string, now: number = Date.now()): string => `ag_${key.replace("/", "_")}_${now.toString(36)}`;

/** 这个会话是哪个智能体的专属对话（`<设备>/<种类>`），不是就是 null。 */
export const ownChatOf = (id: string): string | null => {
  const m = /^ag_([a-z0-9-]+)_([a-z0-9-]+)_[0-9a-z]+$/.exec(id);
  return m && refOf(`${m[1]}/${m[2]}`);
};

/** 一个智能体的所有专属对话，最近说过话的在前；收起来的也在（右上角的历史）。 */
export const ownChatsOf = <T extends RowSession>(sessions: Iterable<T>, key: string): T[] =>
  [...sessions].filter((s) => ownChatOf(s.id) === key).sort((a, b) => sortKey(b) - sortKey(a));

const TITLE_SEP = " 对话：";

/** 专属对话的标题：和谁、第一句说了什么。系统通知、「要你处理」里只看得到标题，所以写上是谁。 */
export function ownChatTitle(who: string, text: string): string {
  const first = text.trim().split("\n")[0]!.slice(0, 40);
  return first ? `和 ${who}${TITLE_SEP}${first}` : `和 ${who} 对话`;
}

/** 它那一页上怎么叫这个对话：只写第一句；12-26 以前开的标题里没有，写什么时候开的。 */
export function ownChatLabel({ id, title }: { id: string; title: string }): string {
  const at = title.indexOf(TITLE_SEP);
  if (at >= 0) return title.slice(at + TITLE_SEP.length);
  const started = new Date(parseInt(id.slice(id.lastIndexOf("_") + 1), 36));
  return `${started.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} 开的`;
}

/** 它正在回答你：专属对话里最后一次提问（`cc-exec ask`）还没答完。 */
export function answering(thread: Pick<Thread, "items" | "tasks" | "asks" | "phase">): boolean {
  for (let i = thread.items.length - 1; i >= 0; i--) {
    const item = thread.items[i]!;
    const call = item.kind === "tool" ? execOf(item) : null;
    if (call && item.kind === "tool") return execState(call, item, execContext(thread, item)).status === "running";
  }
  return false;
}

/** 专属对话里输入框上面那行：跑命令时说在干什么，不露命令；别的时候照常（null）。`key` 是 `<设备>/<种类>`。 */
export function ownActivity(thread: Thread, key: string): string | null {
  if (thread.phase !== "tool" || thread.reminder !== undefined) return null;
  return answering(thread) ? `正在等 ${agentName(key.split("/")[1]!)} 回答` : "正在处理";
}

/** 头像下面那一行：现在怎样。只有在干活（`live`）时头像外圈才转。 */
export function pageStatus(a: AgentInfo, now: { answering: boolean; doing?: LogRecord }): { text: string; live: boolean } {
  const still = (text: string) => ({ text, live: false });
  if (!a.enabled) return still("停用着，不会有活派给它");
  if (a.online === false) return still("这台电脑离线，回来就能用");
  if (a.login === "未登录") return still("没登录，登录后才能用");
  if (a.login === "未安装") return still("电脑上没装它");
  const pause = pauseView(a.pause);
  if (pause) return still(pause.title);
  // 派活记录比对话慢半拍：在专属对话里问的，刚答完那一下也算在回答你，不闪成“正在讨论：…”。
  if (now.answering || ownChatOf(now.doing?.session ?? "") === a.key) return { text: "正在回答你", live: true };
  if (a.problem) return still(`自检没过，只能讨论：${a.problem}`);
  if (now.doing) return { text: `正在${now.doing.task_type === "讨论" ? "讨论" : "做"}：${taskTitle(now.doing)}`, live: true };
  return still("空着，随时可以叫它");
}

/** 输入框上面的建议句：最多三句，正好一行，换来换去输入框不会跳。`null` 是还在添加的（`stopped` 没在动手，比如你说了晚点登录）。 */
export function suggestions(a: AgentInfo | null, stopped = false): string[] {
  if (!a) return [stopped ? "接着装" : "装到哪一步了？", "先不装了"];
  if (!a.enabled) return ["重新用它", "它能干什么？"];
  if (a.login === "未登录") return ["重新登录", "先别用它"];
  // 电脑上只能讨论的、自检没过的：权限调不了，不提改代码。
  if (a.problem || (!a.works && a.tier !== "research")) return ["它能干什么？", "先别用它"];
  const edits = a.tier === "write" || a.tier === "full";
  const stronger = a.models.filter((m) => m.relay !== false).length > 1 ? ["换个更强的模型"] : [];
  return ["它能干什么？", edits ? "别让它改代码" : "让它可以改代码", ...stronger, ...(edits ? ["记住：大活先拆开再派"] : [])].slice(0, 3);
}

export interface PageItem {
  text: string;
  note?: string;
}

/** 中间的一行：平时只有一句（`first`；一条都没有时 `none`，写一句说明），其余的点开往下展开。 */
export interface PageRow {
  icon: string;
  label: string;
  first: PageItem;
  none: boolean;
  more: PageItem[];
  /** 收着时写“还有 N 条”。 */
  count: boolean;
}

/** 中间五行：直接做、先问你、不做（文字由服务器给）、记忆、调整。旧服务器没给，就没有这几行。 */
export function pageRows(a: AgentInfo): PageRow[] {
  if (!a.can) return [];
  const all = (icon: string, label: string, items: PageItem[]): PageRow =>
    ({ icon, label, first: { text: items.map((x) => x.text).join("、") || "没有" }, none: !items.length, more: items, count: false });
  const latest = (icon: string, label: string, items: PageItem[], empty: string): PageRow =>
    ({ icon, label, first: items[0] ?? { text: empty }, none: !items.length, more: items.slice(1), count: true });
  return [
    all("check", "直接做", a.can.go),
    all("bell", "先问你", a.can.ask),
    all("ban", "不做", a.can.no),
    latest("pin", "记忆", a.memory.map((m) => ({ text: m.text, ...(m.from === "review" ? { note: "Claude 审查时记的" } : {}) })), "还没有，你交代的话会记在这里"),
    latest("edit", "调整", a.adjusted.map((c) => ({ text: c.text, note: `原来：${c.was}` })), "还没调整过"),
  ];
}

/** 正在添加时中间的三行，点不开：走到的那步在做（`step` 由服务器给，检查完了是 done），前面的做好了，后面的写什么时候轮到。 */
export function addingRows(step: string): PageRow[] {
  const at = ["install", "login", "check"].indexOf(step), now = at < 0 ? 3 : at;
  return [
    ["安装", "装好了", "正在装，一般几分钟", ""],
    ["登录", "登录好了", "等你，照对话里说的做", "装好了叫你"],
    ["检查", "检查好了", "正在检查，一般几分钟", "登录好了自动做"],
  ].map(([label, done, doing, next], i) => {
    const [icon, text] = i < now ? ["check", done] : i === now ? ["clock", doing] : ["minus", next];
    return { icon: icon!, label: label!, first: { text: text! }, none: i > now, more: [], count: false };
  });
}
