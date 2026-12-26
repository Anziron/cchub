/**
 * 提问（`AskUserQuestion`）的规矩，两半：
 * - 还没答完的卡片（12-26 用户要的，设计仓库 `plans/ui-polish.md`）：选到哪了、下一道问哪题、交什么。一次几题的一题一题来，
 *   答过的随时能改，最后一起交；“其他”和选项并排，多选时一起交。
 * - 答完以后在原位留下的记录：你说了话的（选了、打字回了）是你的气泡，每题一行；跳过、没有回答的是一行灰字。
 *   还在等你回答时没有记录，卡片代表它。
 *
 * 卡片上点“跳过”和在输入框里打字代答，cchub 发给 CLI 的是下面两句话（拒绝这次提问，带上原因）；CLI 把它原样写进结果，
 * 这里靠它认出是哪种。
 */
import type { Question, ToolItem } from "./model.ts";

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

/** 你的气泡里的一行。`blank` 是这一题没有回答（在终端里答时可以只答几题）。 */
export interface SaidRow {
  title: string;
  text: string;
  blank?: boolean;
}

export interface QuestionRecord {
  /** 答了；跳过；在输入框打字回的；没有回答（被打断、被拒、卡片被清掉）。 */
  status: "answered" | "skipped" | "replied" | "none";
  rows: QuestionRow[];
  /** 你说了什么：画成你的气泡。跳过、没有回答、只知道答过（旧记录）时没有，看 `note`。 */
  said?: SaidRow[];
  /** 没有气泡时那一行灰字。 */
  note?: string;
}

const TITLE_MAX = 24;

/** 选项末尾的“（推荐）”：卡片上画成小标签，气泡里不写，点开看到的照原样。多选的几项用“, ”连着。 */
const RECOMMENDED = /\s*[（(](?:推荐|Recommended)[）)](?=$|, )/g;

/** 选项怎么画：名字，和要不要“推荐”小标签。发给 Claude 的仍是原来的整个名字。 */
export function optionLabel(label: string): { text: string; recommended: boolean } {
  const text = label.replace(RECOMMENDED, "");
  return { text, recommended: text !== label };
}

/** 一题的短标题：`header`，没有就是问题第一行（截短）。 */
export function titleOf(question: string, header: unknown): string {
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
  if (tool.unanswered && tool.result === undefined) return { status: "none", rows, note: `${titles}：没有回答` };
  if (result.startsWith(SKIPPED)) return { status: "skipped", rows, note: `${titles}：你跳过了` };
  if (result.startsWith(REPLY_PREFIX)) return { status: "replied", rows, said: [{ title: titles, text: result.slice(REPLY_PREFIX.length) }] };
  if (tool.isError) return { status: "none", rows, note: `${titles}：没有回答` };
  if (rows.every((row) => row.answer === undefined)) return { status: "answered", rows, note: `${titles}：已回答` };
  return {
    status: "answered", rows,
    said: rows.map(({ title, answer }) => (answer === undefined ? { title, text: "没有回答", blank: true } : { title, text: answer.replace(RECOMMENDED, "") })),
  };
}

// ---- 还没答完的卡片 ----

/** 一题选到哪了：点中的选项，和“其他”里写的字。 */
export interface Pick {
  picked: string[];
  other: string;
}

/** 一张卡片答到哪了：每题一份，和正打开着的那题。 */
export interface AskProgress {
  picks: Pick[];
  at: number;
}

export const startAsk = (questions: readonly Question[]): AskProgress => ({ picks: questions.map(() => ({ picked: [], other: "" })), at: 0 });

/** 只有一题单选：点一下就是回答，没有“提交”。 */
export const isOneTap = (questions: readonly Question[]): boolean => questions.length === 1 && !questions[0]!.multiSelect;

/** 这一题交什么；还没答是空串。单选点了选项就算选项，没点才算“其他”；多选按选项的顺序，“其他”接在最后。 */
export function answerOf(question: Question, { picked, other }: Pick): string {
  const typed = other.trim();
  if (!question.multiSelect) return picked[0] ?? typed;
  return [...question.options.map((o) => o.label).filter((label) => picked.includes(label)), typed].filter(Boolean).join(", ");
}

/** 下一道没答的：从打开着的往后找，再从头找，不算打开着的这题；没有是 null。 */
export function nextQuestion(questions: readonly Question[], { picks, at }: AskProgress): number | null {
  for (let step = 1; step < questions.length; step++) {
    const i = (at + step) % questions.length;
    if (!answerOf(questions[i]!, picks[i]!)) return i;
  }
  return null;
}

export const openQuestion = (progress: AskProgress, at: number): AskProgress => ({ ...progress, at });

const change = (progress: AskProgress, pick: Pick): AskProgress => ({ ...progress, picks: progress.picks.map((old, i) => (i === progress.at ? pick : old)) });

/** 点了一个选项。单选换成它，还有没答的就打开下一道；多选勾上或去掉，留在这一题。 */
export function pickOption(questions: readonly Question[], progress: AskProgress, label: string): AskProgress {
  const { picked, other } = progress.picks[progress.at]!;
  if (questions[progress.at]!.multiSelect) return change(progress, { picked: picked.includes(label) ? picked.filter((p) => p !== label) : [...picked, label], other });
  const next = change(progress, { picked: [label], other });
  return { ...next, at: nextQuestion(questions, next) ?? next.at };
}

/** 在“其他”里写字。单选时写了字，点过的选项就不算了。 */
export function typeOther(questions: readonly Question[], progress: AskProgress, other: string): AskProgress {
  const { picked } = progress.picks[progress.at]!;
  return change(progress, { picked: !questions[progress.at]!.multiSelect && other.trim() ? [] : picked, other });
}

/** 交给 Claude 的答案（问题原文 → 答案）；还有没答的是 null。 */
export function answersFor(questions: readonly Question[], { picks }: AskProgress): Record<string, string> | null {
  const answers = questions.map((question, i) => [question.question, answerOf(question, picks[i]!)] as const);
  return answers.length && answers.every(([, answer]) => answer) ? Object.fromEntries(answers) : null;
}
