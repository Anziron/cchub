import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BotChat } from "./botStore.ts";
import { fitsInput, inputLine } from "./bots.ts";
import { Icon } from "./Icon.tsx";
import { isTouch } from "./platform.ts";
import type { Store } from "./store.ts";

/** 输入框最高这么多（超了在框里滚），矮窗口里不超过窗口高度的 30%。 */
const MAX_HEIGHT = 160;

/** bot 服务没给提示（settings 的 `hint`）时的占位文字。 */
const HINT = isTouch ? "说点什么；说“帮助”看能说什么" : "说点什么，比如“第 2 条细说”“记住……”；说“帮助”看全部说法";

/**
 * bot 对话的输入框（第六阶段第 12 步）：打的字按收件格式 v1 发给 bot（`store.bots.say`），走到哪显示在对话里。
 * Enter 发送、Shift+Enter 换行（触屏用发送键）；同步中不能发（显示的可能是旧的）；太长的不发。草稿按 bot 存在本机，
 * 「细说」经 `store.fillDraft` 填进来。
 */
export function BotComposer({ store, chat, seen, hint }: { store: Store; chat: BotChat; seen: number; hint?: string }) {
  const key = chat.key;
  const [text, setTextState] = useState(() => store.draft(key));
  const ref = useRef<HTMLTextAreaElement>(null);
  const current = useRef(text);
  current.current = text;
  const setText = (next: string) => {
    setTextState(next);
    store.setDraft(key, next);
  };
  // 别处填了字（「细说」）：换上，聚焦、光标放到最后。别的会话的草稿变了也会走到这里，字没变就不抢焦点。
  useEffect(() => {
    const draft = store.draft(key);
    if (draft === current.current) return;
    setTextState(draft);
    const el = ref.current;
    if (!el) return;
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(draft.length, draft.length));
  }, [store.draftRev, key, store]);
  // 打开一个 bot 就能打字；触屏上聚焦会弹出键盘、挡住内容，不自动聚焦。
  useEffect(() => {
    if (!isTouch) ref.current?.focus();
  }, [key]);
  // 跟着字长高。量之前先锁住外框：否则清空高度的一瞬间消息区变高，贴底的位置被浏览器夹小（同 Composer.tsx）。
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.parentElement;
    if (box) box.style.height = `${box.offsetHeight}px`;
    el.style.height = "";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT, Math.max(44, innerHeight * 0.3))}px`;
    if (box) box.style.height = "";
  }, [text]);

  const said = text.trim();
  const tooLong = !!said && !fitsInput(inputLine({ kind: "text", text: said }, seen));
  const ready = !!said && !tooLong && !chat.syncing;
  const send = () => {
    if (ready && store.bots.say(key, text, seen)) setText("");
  };
  const note = tooLong ? "太长了：一条最多约 5000 个汉字，分几次说" : chat.syncing ? "正在同步，等一下再发" : "";
  return (
    <footer className="dock bot-dock">
      <p className={`bot-dock-note${tooLong ? " warn" : ""}${note ? "" : " empty"}`} aria-live="polite">{note}</p>
      <form className="composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
        <div className="box">
          <textarea
            ref={ref}
            rows={1}
            aria-label={`和${chat.title}说`}
            placeholder={hint ?? HINT}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (!isTouch && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
          />
          <button className={`send${ready ? " ready" : ""}`} aria-label="发送" title="发送（Enter）" disabled={!ready}><Icon name="enter" size={15} /></button>
        </div>
      </form>
    </footer>
  );
}
