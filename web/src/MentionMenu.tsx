/**
 * 输入框的 @ 菜单（12-16「协同」放开权限，用户定；设计仓库 `plans/agents-open.md` 第 10 条）：光标前在打 @ 时弹出各家，
 * ↑↓ 选、回车或 Tab 插入 `@显示名 `、Esc 关；用不了的那家写原因、不能选。发出去后由服务器上的钩子认成点名，Claude 把那句话
 * 原样转给它。认 @、列哪几家、怎么插在 `mention.ts`；样子沿用 `/` 命令菜单（`.commands`）。
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { AgentIcon } from "./AgentIcon.tsx";
import { handleCommandMenuKey } from "./commandMenu.ts";
import { applyMention, mentionQuery, mentionTargets, type MentionTarget } from "./mention.ts";
import type { Store } from "./store.ts";

function MentionMenu({ targets, selected, onChoose }: { targets: MentionTarget[]; selected: string | undefined; onChoose: (target: MentionTarget) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <div className="commands mention-menu" role="listbox" aria-label="@ 某一家" ref={ref}>
      {targets.map((t) => (
        <button
          type="button"
          key={t.kind}
          role="option"
          aria-selected={t.kind === selected}
          aria-disabled={t.disabled}
          className={t.disabled ? "off" : t.kind === selected ? "on" : ""}
          // 用 mousedown，不让输入框失去焦点。
          onMouseDown={(event) => { event.preventDefault(); if (!t.disabled) onChoose(t); }}
        >
          <b className="mention-name"><AgentIcon kind={t.kind} size={15} />@{t.name}</b>
          <small>{t.disabled ? `${t.reason}，现在转不过去` : "Claude 把这句话原样转给它"}</small>
        </button>
      ))}
    </div>
  );
}

/**
 * 输入框接上 @ 菜单：`track` 在输入、移动光标、拿到焦点时记下光标位置（失去焦点传 null，菜单收起）；`onKeyDown` 先于别的
 * 按键处理（菜单开着时接走方向键和回车；输入法组字时不接）。
 */
export function useMentionMenu(store: Store, text: string, setText: (text: string) => void, ref: RefObject<HTMLTextAreaElement | null>) {
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  // Esc 关掉的是这一处（文字和光标都没变时不再弹）。
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const moveTo = useRef<number | null>(null);
  const query = caret === null ? null : mentionQuery(text, caret);
  const open = query !== null && closedFor !== `${caret}\n${text}`;
  useEffect(() => {
    if (open) store.agents.ensureList();
  }, [open, store]);
  const targets = open && !store.agents.absent ? mentionTargets(store.agents.list.data?.agents ?? null, query.query) : [];
  const choosable = targets.filter((t) => !t.disabled);
  const selected = Math.min(index, Math.max(0, choosable.length - 1));
  useEffect(() => setIndex(0), [query?.query]);
  // 插入后光标放到名字后面的空格之后：等 React 写进新文字再放。
  useLayoutEffect(() => {
    if (moveTo.current === null) return;
    ref.current?.setSelectionRange(moveTo.current, moveTo.current);
    setCaret(moveTo.current);
    moveTo.current = null;
  }, [text, ref]);
  const close = () => setClosedFor(`${caret}\n${text}`);
  const choose = (target: MentionTarget) => {
    if (!query || target.disabled) return;
    const next = applyMention(text, query, target.kind);
    if (next.text === text) {
      // 名字已经打全、后面本来就有空格：文字不变，直接把光标挪到空格后面（菜单跟着收起）。
      ref.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
      return;
    }
    moveTo.current = next.caret;
    setText(next.text);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || !targets.length || event.nativeEvent.isComposing) return false;
    // 列出来的都用不了：回车、Tab 先收起菜单（不把半截的 @ 发出去），再按一次才发。
    if (!choosable.length && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
      event.preventDefault();
      close();
      return true;
    }
    return handleCommandMenuKey(event, choosable, selected, { select: setIndex, choose, close });
  };
  const track = (el: HTMLTextAreaElement | null) => setCaret(el && el.selectionStart === el.selectionEnd ? el.selectionStart : null);
  const menu = targets.length ? <MentionMenu targets={targets} selected={choosable[selected]?.kind} onChoose={choose} /> : null;
  return { menu, onKeyDown, track };
}
