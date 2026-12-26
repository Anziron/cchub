import type { Thread } from "./model.ts";

export interface HistoryState {
  draft: string;
  entries: string[];
  index: number;
}

interface HistoryInput {
  key: string;
  text: string;
  selectionStart: number;
  selectionEnd: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  /** 框里的字只占一行（自动折行也算多行）。要量一次排版，用到才问。 */
  oneLine: () => boolean;
}

export function threadHistory(thread: Thread): string[] {
  return thread.items.flatMap((item) => {
    if (item.kind !== "user" || item.state === "failed") return [];
    return item.text.trim() ? [item.text] : [];
  });
}

/**
 * 上下键翻以前发过的话。光标在文字中间时一律只移动光标，写到一半的内容不会被换掉（用户 12-26 提）：
 * - 往上：光标在最前面；或者在最后面，并且只有一行，或正在翻、翻出来的这条没动过。
 * - 往下：正在翻，光标在最后面。
 * 别的时候返回 undefined，方向键照常。翻出来又改过，就算你自己写的：再翻时它是草稿，翻回来还在。
 * 翻阅期间固定条目和草稿，收到新消息时才不会跳到别的位置。
 */
export function navigateHistory(history: readonly string[], state: HistoryState | null, input: HistoryInput): { state: HistoryState | null; text?: string } | undefined {
  const { key, text, selectionStart: caret, selectionEnd, shiftKey, ctrlKey, altKey, metaKey, isComposing, oneLine } = input;
  if (shiftKey || ctrlKey || altKey || metaKey || isComposing || caret !== selectionEnd) return;
  const browsing = state && state.entries[state.index] === text ? state : null;
  const atEnd = caret === text.length;

  if (key === "ArrowUp") {
    if (caret > 0 && !(atEnd && (browsing || oneLine()))) return;
    if (!browsing) {
      if (!history.length) return;
      // 输入框会把回车统一成 \n（在终端里粘贴的带 \r），先统一好，翻出来的才比得出有没有动过。
      const lines = history.map((entry) => entry.replace(/\r\n?/g, "\n"));
      const entries = lines.filter((entry, i) => entry !== lines[i - 1]);
      const index = entries.length - 1;
      return { state: { draft: text, entries, index }, text: entries[index] };
    }
    if (browsing.index === 0) return { state: browsing };
    const index = browsing.index - 1;
    return { state: { ...browsing, index }, text: browsing.entries[index] };
  }

  if (key !== "ArrowDown" || !browsing || !atEnd) return;
  const index = browsing.index + 1;
  if (index === browsing.entries.length) return { state: null, text: browsing.draft };
  return { state: { ...browsing, index }, text: browsing.entries[index] };
}
