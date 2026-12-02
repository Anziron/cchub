/**
 * 大图的舞台和底部缩放条：打开时适应窗口；滚轮、双指缩放，比舞台大时拖动，双击图片或点比例在适应窗口和 100% 之间切换，
 * `+` / `-` / `0` 键缩放和复原；没放大时手指左右滑翻页；点图片外面关闭（拖动后松手不算）。
 * 几何都在 zoom.ts，这里只把指针、滚轮、按键换成那里的调用。
 */
import { useEffect, useReducer, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./Icon.tsx";
import { canPan, clampView, fitScale, moveView, percentText, stepScale, swipeStep, toggleScale, wheelFactor, zoomedIn, type Point, type Size, type View } from "./zoom.ts";

/** 按下后移动超过这么多（px）才算拖动，否则松手算点击。 */
const DRAG_SLOP = 6;
/** 两次点击的间隔（ms）和距离（px）在这以内算双击。自己判断，鼠标和手指一样，不靠浏览器的 dblclick。 */
const DOUBLE_MS = 320;
const DOUBLE_PX = 24;
const CENTER: Point = { x: 0, y: 0 };

/** 一次按下到全部松开。最多认两个指针，第三根手指不管。 */
interface Gesture {
  pointers: Map<number, Point>;
  /** 这一段开始时的视图：单指开始、第二根手指按下、双指松开一根时都重新记。 */
  start: View;
  /** 这一段开始时的位置（相对舞台中心）：单指是指针，双指是中点。 */
  from: Point;
  /** 双指开始时的距离。 */
  dist: number;
  /** 第一下按下的位置（client 坐标），判断动没动、滑了多远。 */
  down: Point;
  moved: boolean;
  onImage: boolean;
  touch: boolean;
  mode: "none" | "pan" | "swipe" | "pinch";
}

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const clientPoint = (event: { clientX: number; clientY: number }): Point => ({ x: event.clientX, y: event.clientY });

export function ZoomView({ src, alt, onClose, onSwipe }: { src: string; alt: string; onClose: () => void; onSwipe?: (step: 1 | -1) => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // 手势一帧里会来好几下，状态放在 ref 里同步更新，再请 React 重画：处理函数读到的总是最新值。
  // view 为 null 表示适应窗口（跟着窗口大小变）；swipe 是没放大时手指横向拖了多远；ease 表示这次变化带过渡动画。
  const s = useRef<{ image: Size | null; room: Size | null; view: View | null; swipe: number; ease: boolean; panning: boolean }>({
    image: null, room: null, view: null, swipe: 0, ease: false, panning: false,
  });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ time: number; at: Point } | null>(null);

  /** 现在显示的视图：没缩放过就是适应窗口；缩放过的收进范围（窗口变小以后也一样）。图片或舞台尺寸还不知道时为 null。 */
  const shown = (): View | null => {
    const { image, room, view } = s.current;
    if (!image || !room || !room.width || !room.height) return null;
    return view ? clampView(view, image, room) : { scale: fitScale(image, room), x: 0, y: 0 };
  };
  /** 换成新视图；等于适应窗口就记成 null，之后跟着窗口大小变。 */
  const commit = (next: View, ease: boolean) => {
    const { image, room } = s.current;
    if (!image || !room) return;
    s.current.view = Math.abs(next.scale - fitScale(image, room)) < 1e-6 ? null : next;
    s.current.ease = ease;
    rerender();
  };
  /** client 坐标换成相对舞台中心的点。 */
  const toRoom = (p: Point): Point => {
    const r = roomRef.current!.getBoundingClientRect();
    return { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 };
  };
  /** 以舞台上一点为中心缩放到 `scale`（按钮、按键用舞台中心）。 */
  const zoomTo = (scale: (now: View, fit: number) => number, at: Point, ease: boolean) => {
    const now = shown();
    const { image, room } = s.current;
    if (!now || !image || !room) return;
    commit(moveView(now, at, at, scale(now, fitScale(image, room)), image, room), ease);
  };
  const step = (direction: 1 | -1) => zoomTo((now, fit) => stepScale(now.scale, direction, fit), CENTER, true);
  const toggle = (at: Point) => zoomTo((now, fit) => toggleScale(now.scale, fit), at, true);
  const reset = () => {
    s.current.view = null;
    s.current.ease = true;
    rerender();
  };

  // 放图区域的尺寸：适应窗口按它算，窗口变了跟着变。
  useEffect(() => {
    const el = roomRef.current;
    if (!el) return;
    const measure = () => {
      const old = s.current.room;
      if (old && old.width === el.clientWidth && old.height === el.clientHeight) return;
      s.current.room = { width: el.clientWidth, height: el.clientHeight };
      rerender();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 滚轮缩放：React 的 onWheel 是被动监听，拦不住页面自己的 Ctrl+滚轮缩放，所以自己挂。
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture.current) return;
      const factor = wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      if (factor !== 1) zoomTo((now) => now.scale * factor, toRoom(clientPoint(event)), false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []); // 处理函数只读 ref，挂一次就行（下同）。

  // + / - / 0：和翻页、Esc 一样在捕获阶段处理，不再往下传。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey) return;
      if (event.key === "+" || event.key === "=") step(1);
      else if (event.key === "-" || event.key === "_") step(-1);
      else if (event.key === "0") reset();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);

  /** 双指：从现在的视图、两指中点和距离开始捏合。 */
  const beginPinch = (g: Gesture, now: View) => {
    const [a, b] = [...g.pointers.values()];
    g.mode = "pinch";
    g.moved = true;
    g.start = now;
    g.from = toRoom(midpoint(a, b));
    g.dist = Math.max(1, distance(a, b));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = shown();
    if (!now || (event.pointerType === "mouse" && event.button !== 0)) return;
    let g = gesture.current;
    // 同一个指针又按下：上一次的松开没收到，丢掉重来，免得手势一直卡着。
    if (g?.pointers.has(event.pointerId)) g = gesture.current = null;
    if (g && g.pointers.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const p = clientPoint(event);
    s.current.ease = false;
    if (!g) {
      gesture.current = {
        pointers: new Map([[event.pointerId, p]]), start: now, from: toRoom(p), dist: 0, down: p,
        moved: false, onImage: event.target === imgRef.current, touch: event.pointerType === "touch", mode: "none",
      };
      return;
    }
    // 第二根手指：放弃翻页，改成捏合。
    g.pointers.set(event.pointerId, p);
    s.current.swipe = 0;
    beginPinch(g, now);
    rerender();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    const { image, room } = s.current;
    if (!g || !g.pointers.has(event.pointerId) || !image || !room) return;
    const p = clientPoint(event);
    g.pointers.set(event.pointerId, p);
    if (g.mode === "pinch") {
      const [a, b] = [...g.pointers.values()];
      commit(moveView(g.start, g.from, toRoom(midpoint(a, b)), (g.start.scale * distance(a, b)) / g.dist, image, room), false);
      return;
    }
    if (!g.moved) {
      if (distance(p, g.down) < DRAG_SLOP) return;
      g.moved = true;
      g.mode = canPan(g.start, image, room) ? "pan" : g.touch && onSwipe && !zoomedIn(g.start, image, room) ? "swipe" : "none";
      s.current.panning = g.mode === "pan";
    }
    if (g.mode === "pan") commit(moveView(g.start, g.from, toRoom(p), g.start.scale, image, room), false);
    else if (g.mode === "swipe") {
      s.current.swipe = p.x - g.down.x;
      rerender();
    }
  };

  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || !g.pointers.has(event.pointerId)) return;
    g.pointers.delete(event.pointerId);
    const { image, room } = s.current;
    if (g.pointers.size === 1) {
      // 双指松开一根：剩下那根从现在的位置和视图接着拖，不跳。
      const now = shown();
      if (now && image && room) {
        g.start = now;
        g.from = toRoom([...g.pointers.values()][0]);
        g.mode = canPan(now, image, room) ? "pan" : "none";
        s.current.panning = g.mode === "pan";
      }
      return;
    }
    gesture.current = null;
    s.current.panning = false;
    if (g.mode === "swipe") {
      const turn = cancelled || !room ? 0 : swipeStep(event.clientX - g.down.x, event.clientY - g.down.y, room.width);
      if (turn && onSwipe) return onSwipe(turn); // 换图后整个组件按 key 重建
      s.current.swipe = 0;
      s.current.ease = true;
      return rerender();
    }
    rerender();
    if (cancelled || g.moved) return;
    // 没动过就是点击：点在图片外面关闭；点在图片上看是不是双击。
    if (!g.onImage) return onClose();
    const at = clientPoint(event);
    const tap = lastTap.current;
    if (tap && event.timeStamp - tap.time < DOUBLE_MS && distance(at, tap.at) < DOUBLE_PX) {
      lastTap.current = null;
      toggle(toRoom(at));
    } else lastTap.current = { time: event.timeStamp, at };
  };

  const now = shown();
  const { image, room, swipe, ease, panning } = s.current;
  let style: CSSProperties = { visibility: "hidden" };
  if (now && image) {
    const width = image.width * now.scale;
    const height = image.height * now.scale;
    style = { width, height, transform: `translate(${now.x + swipe - width / 2}px, ${now.y - height / 2}px)` };
  }
  const fit = image && room ? fitScale(image, room) : 1;
  const pannable = !!(now && image && room && canPan(now, image, room));
  const zoomed = !!(now && image && room && zoomedIn(now, image, room));
  const toggleLabel = zoomed ? "适应窗口" : fit < 1 ? "原始大小" : "放大到 200%";
  return (
    <>
      <div
        ref={stageRef}
        className={`viewer-stage${pannable ? " pannable" : ""}${panning ? " panning" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => onPointerEnd(event, false)}
        onPointerCancel={(event) => onPointerEnd(event, true)}
        onLostPointerCapture={(event) => onPointerEnd(event, true)}
      >
        <div ref={roomRef} className="viewer-room">
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            draggable={false}
            className={ease ? "ease" : undefined}
            style={style}
            onLoad={(event) => {
              const el = event.currentTarget;
              // 没写尺寸的 SVG 读不到原图尺寸，按浏览器的默认 300×150 算。
              s.current.image = { width: el.naturalWidth || 300, height: el.naturalHeight || 150 };
              rerender();
            }}
          />
        </div>
      </div>
      <div className="viewer-zoom-row" onClick={(event) => event.target === event.currentTarget && onClose()}>
        {now ? (
          <div className="viewer-zoom">
            <button type="button" aria-label="缩小" title="缩小（-）" disabled={stepScale(now.scale, -1, fit) >= now.scale - 1e-6} onClick={() => step(-1)}>
              <Icon name="minus" />
            </button>
            <button type="button" className="pct" aria-label={`${percentText(now.scale)}，点一下${toggleLabel}`} title={`${toggleLabel}${zoomed ? "（0）" : ""}，双击图片也可以`} onClick={() => toggle(CENTER)}>
              {percentText(now.scale)}
            </button>
            <button type="button" aria-label="放大" title="放大（+）" disabled={stepScale(now.scale, 1, fit) <= now.scale + 1e-6} onClick={() => step(1)}>
              <Icon name="plus" />
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
