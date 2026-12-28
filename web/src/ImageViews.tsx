/** 图片的显示：输入框里待发的截图、消息里的截图、Claude 读过的图，点开看大图（可以左右翻、缩放、拖动）。 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.tsx";
import { imageSrc, type PastedImage } from "./images.ts";
import { activeFetcher, loadImage, readyImage, type Loaded } from "./imageCache.ts";
import { OLD_SERVER, type GalleryItem, type ImageRef } from "./logImages.ts";
import type { MessageImage } from "./model.ts";
import { ZoomView } from "./ZoomView.tsx";

/** 尺寸说明：缩小过的带上原图尺寸。放回输入框的旧截图不知道尺寸，返回空串。 */
const sizeText = (image: PastedImage): string => {
  if (!image.width) return "";
  const size = `${image.width}×${image.height}`;
  return image.originalWidth !== image.width ? `${size}（原图 ${image.originalWidth}×${image.originalHeight}，已缩小）` : size;
};

/**
 * 输入框里粘贴的截图，和拖进来的文件标签排在一行。缩略图按比例整张放下（不裁剪），
 * 鼠标停上去在上方弹出大一点的预览和尺寸；点一下看大图，在这几张里左右翻。
 */
export function PastedChips({ images, onRemove }: { images: PastedImage[]; onRemove: (id: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  // 大图开着时按回车发出去，截图清空了：关掉，免得下次贴图时又自己弹出来。
  const stale = open !== null && open >= images.length;
  useEffect(() => {
    if (stale) setOpen(null);
  }, [stale]);
  const items: GalleryItem[] = images.map((image, i) => ({
    ref: { image },
    name: images.length > 1 ? `截图（${i + 1}）` : "截图",
    meta: sizeText(image) || undefined,
  }));
  return (
    <>
      {images.map((image, i) => (
        <span key={image.id} className="img-chip">
          <button type="button" className="img-open" aria-label={`查看截图 ${sizeText(image)}`.trim()} onClick={() => setOpen(i)}>
            <img src={imageSrc(image)} alt="" />
          </button>
          <span className="img-pop" aria-hidden="true">
            <img src={imageSrc(image)} alt="" />
            {sizeText(image) ? <em>{sizeText(image)}</em> : null}
          </span>
          <button type="button" className="img-remove" aria-label="移除" onClick={() => onRemove(image.id)}><Icon name="close" size={10} /></button>
        </span>
      ))}
      {open !== null && !stale ? <Gallery items={items} start={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** 滚到看得见（前后各留 300px）才算看到；看到过就一直算，免得滚走时把正在取的图丢掉。 */
function useSeen<T extends Element>(): [RefObject<T | null>, boolean] {
  const box = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (seen || !el) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: "300px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [seen]);
  return [box, seen];
}

const refKey = (ref: ImageRef): string =>
  [ref.session, ref.source?.seq, ref.source?.index, ref.image.data.length].join("|");

/**
 * 找图：自带数据或窗口内存表里有就直接用（展开、收起后新画的缩略图不先闪占位）；`wanted` 为真时才去本机缓存和 hubd 找。
 * null 表示还在找。
 */
function useLoaded(ref: ImageRef, wanted: boolean): { state: Loaded | null; retry: () => void } {
  const [state, setState] = useState<Loaded | null>(() => {
    const image = readyImage(ref);
    return image ? { image } : null;
  });
  const [attempt, setAttempt] = useState(0);
  const key = refKey(ref);
  const latest = useRef(ref);
  latest.current = ref;
  useEffect(() => {
    const now = latest.current;
    const ready = readyImage(now);
    if (ready) {
      setState((old) => (old && "image" in old && old.image === ready ? old : { image: ready }));
      return;
    }
    if (!wanted) return;
    let live = true;
    setState(null);
    void loadImage(now, activeFetcher()).then((result) => {
      if (live) setState(result);
    });
    return () => {
      live = false;
    };
  }, [key, wanted, attempt]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

/** 一张缩略图：没滚到时是静止的灰色占位，正在取时闪光，取不到时说明原因、点一下重试。 */
export function LogThumb({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  const [box, seen] = useSeen<HTMLSpanElement>();
  const { state, retry } = useLoaded(item.ref, seen);
  const failed = state && "error" in state ? state.error : null;
  // 闪光只在真正取图时：空闲时不留常驻动画（设计文档的桌面端资源约束）。
  const loading = seen && !state;
  return (
    <span ref={box} className={`log-thumb${loading ? " loading" : ""}${failed ? " failed" : ""}`} title={failed ?? item.name}>
      {state && "image" in state ? (
        <button type="button" aria-label={`查看 ${item.name}`} onClick={onOpen}>
          <img src={imageSrc(state.image)} alt="" />
          <span className="log-name">{item.name}</span>
        </button>
      ) : failed ? (
        <button type="button" aria-label={`重试：${failed}`} onClick={retry}>
          <Icon name="image" size={14} />
          <span>{failed === OLD_SERVER ? "服务端需要升级" : "图片取不到"}</span>
        </button>
      ) : (
        <Icon name="image" size={14} />
      )}
    </span>
  );
}

/** 一排缩略图（工具结果里的图、「图片」窗格之外的地方），点开看大图，在这一排里左右翻。 */
export function ImageStrip({ items, className }: { items: GalleryItem[]; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className={className ? `log-images ${className}` : "log-images"}>
      {items.map((item, i) => <LogThumb key={refKey(item.ref) + i} item={item} onOpen={() => setOpen(i)} />)}
      {open !== null ? <Gallery items={items} start={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/**
 * 大图查看器：顶上一条写名字、说明、第几张，两边箭头翻页（也可以按 ← →、手指左右滑），底部缩放条；
 * 缩放和拖动见 ZoomView.tsx。Esc、✕ 或点图片外面关掉（Esc 不再往下传，免得同时中断这一轮）。
 */
export function Gallery({ items, start, onClose }: { items: GalleryItem[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const many = items.length > 1;
  const go = (step: number) => setAt((i) => (i + step + items.length) % items.length);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (many && event.key === "ArrowLeft") go(-1);
      else if (many && event.key === "ArrowRight") go(1);
      else return;
      event.stopPropagation();
      event.preventDefault();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  });
  const index = Math.min(at, items.length - 1);
  const item = items[index];
  const { state, retry } = useLoaded(item.ref, true);
  // 门户里的点击照样沿 React 树往上冒，不能让它碰到外面（比如窗格里点卡片会再打开一次）。
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return createPortal(
    <div className="image-viewer" role="dialog" aria-modal="true" aria-label="查看图片" onClick={stop}>
      <div className="viewer-bar">
        <b>{item.name}</b>
        <em>{[item.meta, many ? `${index + 1} / ${items.length}` : ""].filter(Boolean).join(" · ")}</em>
        <button type="button" aria-label="关闭" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      {state && "image" in state ? (
        // 每张图一个舞台：翻页后缩放复原。
        <ZoomView key={index} src={imageSrc(state.image)} alt={item.name} onClose={onClose} onSwipe={many ? go : undefined} />
      ) : (
        <>
          <div className="viewer-stage waiting" onClick={onClose}>
            <span className="viewer-note" onClick={stop}>
              {state ? state.error : "正在加载…"}
              {state ? <button type="button" onClick={retry}>重试</button> : null}
            </span>
          </div>
          <div className="viewer-zoom-row" onClick={onClose} />
        </>
      )}
      {many ? (
        <>
          <button type="button" className="viewer-nav prev" aria-label="上一张" onClick={() => go(-1)}><Icon name="back" size={20} /></button>
          <button type="button" className="viewer-nav next" aria-label="下一张" onClick={() => go(1)}><Icon name="forward" size={20} /></button>
        </>
      ) : null}
    </div>,
    document.body,
  );
}

/** 「图片」窗格点「定位」：请消息流滚到这一步。`turn` 是所在轮次（还没画出来时先展开），`selector` 找到具体位置。 */
export interface LocateDetail {
  session: string;
  turn: string;
  selector: string;
}
export const LOCATE_EVENT = "cchub-locate";
export const locateInThread = (detail: LocateDetail): void => {
  dispatchEvent(new CustomEvent<LocateDetail>(LOCATE_EVENT, { detail }));
};

/** 用户消息里的截图。数据被 hubd 省掉时按日志位置取（本机缓存没有再问 hubd）；取不到时显示占位，点一下重试。 */
export function MessageImages({ images, session, seq }: { images: MessageImage[]; session?: string; seq?: number }) {
  const [open, setOpen] = useState<number | null>(null);
  const items: GalleryItem[] = images.map((image, i) => ({
    ref: { image, session, source: seq === undefined ? undefined : { seq, index: i } },
    name: images.length > 1 ? `截图（${i + 1}）` : "截图",
  }));
  return (
    <div className="user-images">
      {items.map((item, i) => <MessageImageView key={i} item={item} onOpen={() => setOpen(i)} />)}
      {open !== null ? <Gallery items={items} start={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function MessageImageView({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  const [box, seen] = useSeen<HTMLSpanElement>();
  const { state, retry } = useLoaded(item.ref, seen);
  if (!state || "error" in state) {
    return (
      <span ref={box} className="img-placeholder" title={state?.error}>
        <Icon name="image" size={13} />
        {state ? <button type="button" onClick={retry}>图片</button> : "图片"}
      </span>
    );
  }
  return (
    <button type="button" className="img-thumb" aria-label="查看截图" onClick={onOpen}>
      <img src={imageSrc(state.image)} alt="截图" />
    </button>
  );
}
