/**
 * 答完的提问（`AskUserQuestion`）在对话里留下的那一行（12-21 用户定，设计仓库 `plans/ask-card.md`）：原位一行
 * “标题：你答 …”，不并进“用了 N 个工具”，点开看完整问题。还在等你回答时没有这一行，卡片代表它。
 *
 * 卡片上点“跳过”和在输入框里打字代答，cchub 发给 CLI 的是下面两句话（拒绝这次提问，带上原因）；CLI 把它原样写进结果，
 * 这里靠它认出是哪种。
 */
import type { ToolItem } from "./model.ts";

/** 卡片上点了“跳过”。 */
export const SKIPPED = "用户没有回答这个问题";
/** 卡片在等时，在输入框里打的话当作回复：这句话后面接原文。 */
export const REPLY_PREFIX = "用户没有选选项，而是回复：";

export interface QuestionRow {
  /** 每题的短标签（`header`），没有就是问题第一行（截短）。 */
  title: string;
  question: string;
  /** 答案；不知道（旧记录没有结构化的答案、没答）时没有。 */
  answer?: string;
}

export interface QuestionRecord {
  /** 答了；跳过；在输入框打字回的；没有回答（被打断、被拒、卡片被清掉）。 */
  status: "answered" | "skipped" | "replied" | "none";
  rows: QuestionRow[];
  /** 打字回复的原文。 */
  reply?: string;
  /** 收起时那一行的字。 */
  summary: string;
}

const TITLE_MAX = 24;

/** 选项末尾的“（推荐）”：收起的那一行里不写（一次几题时占掉大半行），点开看到的照原样。多选的几项用“, ”连着。 */
const RECOMMENDED = /\s*[（(](?:推荐|Recommended)[）)](?=$|, )/g;

function titleOf(question: string, header: unknown): string {
  if (typeof header === "string" && header.trim()) return header.trim();
  const first = question.split("\n")[0]!.trim();
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX)}…` : first;
}

function rowsOf(tool: ToolItem): QuestionRow[] {
  const questions = Array.isArray(tool.input.questions) ? (tool.input.questions as unknown[]) : [];
  return questions.flatMap((q) => {
    if (!q || typeof q !== "object") return [];
    const { question, header } = q as { question?: unknown; header?: unknown };
    if (typeof question !== "string") return [];
    const answer = tool.answers?.[question];
    return [{ title: titleOf(question, header), question, ...(answer !== undefined ? { answer } : {}) }];
  });
}

/** 还在等你回答的提问：没有结果，卡片也没被清掉。对话里只由卡片代表它，工具那一行不画。 */
export const isPendingQuestion = (tool: ToolItem): boolean =>
  tool.name === "AskUserQuestion" && tool.result === undefined && !tool.unanswered;

/** 一次提问答完后的记录；还在等你回答或不是提问时是 null。 */
export function questionRecord(tool: ToolItem): QuestionRecord | null {
  if (tool.name !== "AskUserQuestion" || isPendingQuestion(tool)) return null;
  const rows = rowsOf(tool);
  const titles = rows.length ? rows.map((row) => row.title).join("、") : "提问";
  const result = tool.result ?? "";
  if (tool.unanswered && tool.result === undefined) return { status: "none", rows, summary: `${titles}：没有回答` };
  if (result.startsWith(SKIPPED)) return { status: "skipped", rows, summary: `${titles}：你跳过了` };
  if (result.startsWith(REPLY_PREFIX)) {
    const reply = result.slice(REPLY_PREFIX.length);
    return { status: "replied", rows, reply, summary: `${titles}：你回复 ${reply}` };
  }
  if (tool.isError) return { status: "none", rows, summary: `${titles}：没有回答` };
  const said = rows.map((row) => `${row.title}：${row.answer !== undefined ? `你答 ${row.answer.replace(RECOMMENDED, "")}` : "已回答"}`);
  return { status: "answered", rows, summary: said.length ? said.join("；") : "提问：已回答" };
}
