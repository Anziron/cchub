/**
 * 输入框的 @ 某一家（12-16「协同」放开权限，用户定；设计仓库 `plans/agents-open.md` 第 10 条）：在输入框里打 @ 弹出各家，
 * 选了插入 `@显示名 `；发出去后由服务器上的钩子（agent-config 的 `collab-context`）认成点名，Claude 把那句话原样转给它
 * （问题走 `cc-exec ask`，要动手的走 `cc-exec run`），它的回答在群聊里单独显示。认 @ 的规矩和钩子同一套：`@` 前面不是
 * 字母、数字、`_`、`.`、`@`（邮箱不算），后面紧跟的不是字母、数字（所以插入时带一个空格）；名字认显示名和别名，大小写都行。
 * 组件在 `MentionMenu.tsx`。
 */
import { agentName, kindOfAlias, mentionNames, type AgentInfo } from "./agents.ts";
import { KIND_ORDER, kindsIn, usable, whyNot } from "./collab.ts";

/** 认 @ 的写法，和服务器 lib/cc_names.py 的 `_AT` 同一个意思（Python 的 `\w` 认各国文字，这里用 Unicode 的字母、数字）；
 * 名字是钩子认的那一份（`mentionNames`：读到登记表后是服务器给的，12-17 起叫法只在服务器写一份）。 */
const mentionRegex = () => {
  const names = mentionNames().map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
  return new RegExp(String.raw`(?<![\p{L}\p{N}_.@])@(${names.join("|")})(?![\p{L}\p{N}_])`, "giu");
};
/** 光标前正在打的 @：`@` 前面同上，后面是还没打完的名字。 */
const TYPING = /(?<![\p{L}\p{N}_.@])@([\p{L}\p{N}_]{0,20})$/u;

export interface MentionQuery {
  /** `@` 的位置。 */
  start: number;
  /** 光标位置。 */
  end: number;
  /** 打了的半截名字。 */
  query: string;
}

/** 光标前是不是在打 @（是就弹菜单）。 */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const match = TYPING.exec(text.slice(0, caret));
  return match ? { start: caret - match[0].length, end: caret, query: match[1]! } : null;
}

export interface MentionTarget {
  kind: string;
  name: string;
  /** 用不了的原因（已停用、暂停中、未登录…）；能用是空串。 */
  reason: string;
  disabled: boolean;
}

/** 一种能用哪些字筛出来：种类、显示名、别名。 */
const namesOf = (kind: string) => [kind, agentName(kind), ...mentionNames().filter((n) => kindOfAlias(n) === kind)].map((n) => n.toLowerCase());

/**
 * @ 菜单列哪几家：登记表里钩子认得的种类，每种一行，有一台能用就能选（能用的在前），都用不了的写第一台的原因、不能选；
 * 按打的字筛（名字或别名开头）。登记表还没读到时照钩子认的三种列、都能选（用不了的由 Claude 说明原因）。
 */
export function mentionTargets(agents: AgentInfo[] | null, query: string): MentionTarget[] {
  const q = query.toLowerCase();
  const rows: MentionTarget[] = agents === null
    ? KIND_ORDER.map((kind) => ({ kind, name: agentName(kind), reason: "", disabled: false }))
    : kindsIn(agents).filter((kind) => KIND_ORDER.includes(kind)).map((kind) => {
      const all = agents.filter((a) => a.exec === kind);
      const ok = all.some(usable);
      return { kind, name: agentName(kind), reason: ok ? "" : whyNot(all[0]!), disabled: !ok };
    });
  return rows.filter((r) => !q || namesOf(r.kind).some((n) => n.startsWith(q))).sort((a, b) => Number(a.disabled) - Number(b.disabled));
}

/** 选了一家：`@半截名字` 换成 `@显示名` 加一个空格（后面本来就是空白不加），光标放在空格后面。 */
export function applyMention(text: string, q: MentionQuery, kind: string): { text: string; caret: number } {
  const mention = `@${agentName(kind)}`;
  const rest = text.slice(q.end);
  const spaced = /^\s/.test(rest);
  return { text: text.slice(0, q.start) + mention + (spaced ? "" : " ") + rest, caret: q.start + mention.length + 1 };
}

/** 消息里认得出的 @ 拆成片段（`kind` 是种类），别的原样；界面把认得出的标成小标签。 */
export function mentionParts(text: string): { text: string; kind?: string }[] {
  const parts: { text: string; kind?: string }[] = [];
  let at = 0;
  for (const match of text.matchAll(mentionRegex())) {
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ text: match[0], kind: kindOfAlias(match[1]!) });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
