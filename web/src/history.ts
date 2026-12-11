import type { Thread } from "./model.ts";
import { splitCollab } from "./collab.ts";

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
}

export function threadHistory(thread: Thread): string[] {
  return thread.items.flatMap((item) => {
    if (item.kind !== "user" || item.state === "failed") return [];
    const { text } = splitCollab(item.text);
    return text.trim() ? [text] : [];
  });
}

/** 翻阅期间固定条目和草稿，收到新消息时才不会跳到别的位置。 */
export function navigateHistory(history: readonly string[], state: HistoryState | null, input: HistoryInput): { state: HistoryState | null; text?: string } | undefined {
  const { key, text, selectionStart, selectionEnd, shiftKey, ctrlKey, altKey, metaKey, isComposing } = input;
  if (shiftKey || ctrlKey || altKey || metaKey || isComposing || selectionStart !== selectionEnd) return;

  if (key === "ArrowUp") {
    if (text.slice(0, selectionStart).includes("\n")) return;
    if (!state) {
      if (!history.length) return;
      const entries = history.filter((entry, i) => i === 0 || entry !== history[i - 1]);
      const index = entries.length - 1;
      return { state: { draft: text, entries, index }, text: entries[index] };
    }
    if (state.index === 0) return { state };
    const index = state.index - 1;
    return { state: { ...state, index }, text: state.entries[index] };
  }

  if (key !== "ArrowDown" || !state || text.slice(selectionEnd).includes("\n")) return;
  const index = state.index + 1;
  if (index === state.entries.length) return { state: null, text: state.draft };
  return { state: { ...state, index }, text: state.entries[index] };
}
