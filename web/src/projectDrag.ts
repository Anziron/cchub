import { useEffect, useRef, useState } from "react";
import { moveKey } from "./sidebar.ts";

/** 正在拖的项目：`index` 是同一台设备的项目列表里的插入位置（0～项目数）。 */
export interface ProjectDrag {
  key: string;
  section: string;
  index: number;
}

/** 鼠标按下后移动超过这么多像素才算拖动，否则是点击（展开 / 收起）。 */
const MOUSE_SLOP = 4;
/** 触屏要长按才开始拖，免得和滚动列表冲突；长按前手指移动超过这么多像素就当作滚动。 */
const TOUCH_HOLD_MS = 400;
const TOUCH_SLOP = 8;
/** 拖到滚动区上下边缘这么近时自动滚动。 */
const EDGE = 32;

/**
 * 侧栏拖动项目标题调整顺序。只在同一台设备的项目之间挪：目标位置按指针和各项目标题中线比较，
 * 项目元素用 `data-section`、`data-key` 标出（「最近对话」不带 `data-key`，不参与）。
 * 松手时把这台设备的新顺序交给 `commit`；拖过之后紧跟的那次 click 要吞掉（`swallowClick`），不然会顺手展开 / 收起。
 */
export function useProjectDrag(commit: (section: string, keys: string[]) => void) {
  const [drag, setDrag] = useState<ProjectDrag | null>(null);
  const swallow = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const start = (event: React.PointerEvent<HTMLElement>, key: string, section: string) => {
    if (event.button !== 0 || cleanup.current) return;
    const head = event.currentTarget;
    const scroller = head.closest<HTMLElement>(".side-scroll");
    if (!scroller) return;
    const touch = event.pointerType === "touch";
    const pointerId = event.pointerId;
    const x0 = event.clientX;
    const y0 = event.clientY;
    let y = y0;
    let active = false;
    let current: ProjectDrag | null = null;

    const items = () => [...scroller.querySelectorAll<HTMLElement>(".group[data-key]")].filter((el) => el.dataset.section === section);
    const indexAt = (pos: number) => {
      const list = items();
      const i = list.findIndex((el) => {
        const r = (el.querySelector(".group-top") ?? el).getBoundingClientRect();
        return pos < r.top + r.height / 2;
      });
      return i < 0 ? list.length : i;
    };
    const update = () => {
      const box = scroller.getBoundingClientRect();
      if (y < box.top + EDGE) scroller.scrollBy(0, -10);
      else if (y > box.bottom - EDGE) scroller.scrollBy(0, 10);
      const index = indexAt(y);
      if (current?.index !== index) setDrag((current = { key, section, index }));
    };
    // 触屏拖动时不让页面跟着滚。
    const noScroll = (e: TouchEvent) => { if (active) e.preventDefault(); };
    const begin = () => {
      active = true;
      try { head.setPointerCapture(pointerId); } catch { /* 指针已经不在了 */ }
      document.body.classList.add("dragging-project");
      if (touch) navigator.vibrate?.(10);
      update();
    };
    const timer = touch ? setTimeout(begin, TOUCH_HOLD_MS) : undefined;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      if (active) update();
      else if (touch) { if (Math.hypot(e.clientX - x0, e.clientY - y0) > TOUCH_SLOP) finish(false); }
      else if (Math.abs(e.clientY - y0) > MOUSE_SLOP) begin();
    };
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(true); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(false); };
    const finish = (drop: boolean) => {
      const was = active;
      cleanup.current?.();
      if (!was) return;
      // 拖完紧接着的 click 不算点击；没有 click 时下一轮事件循环清掉标记。
      swallow.current = true;
      setTimeout(() => { swallow.current = false; }, 0);
      if (!drop || !current) return;
      const keys = items().map((el) => el.dataset.key!);
      const next = moveKey(keys, key, current.index);
      if (next.join("\n") !== keys.join("\n")) commit(section, next);
    };
    cleanup.current = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", noScroll);
      document.body.classList.remove("dragging-project");
      cleanup.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", noScroll, { passive: false });
  };

  /** 拖动刚结束时返回 true（这次 click 不处理）。 */
  const swallowClick = () => swallow.current;
  return { drag, start, swallowClick };
}
