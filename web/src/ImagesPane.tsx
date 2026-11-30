/** 「图片」窗格：这次会话里出现过的图片（你粘贴发出的截图、Claude 读过的图），按先后排成两列。 */
import { useState } from "react";
import { Gallery, locateInThread, LogThumb } from "./ImageViews.tsx";
import { sessionImages } from "./logImages.ts";
import { isNarrow } from "./platform.ts";
import type { Session, Store } from "./store.ts";

export function ImagesPane({ store, session }: { store: Store; session: Session }) {
  // 条目是原地替换的（工具结果到了，条数不变），不能按数组记忆，每次重算（只是遍历一遍）。
  const images = sessionImages(session.thread.items, session.id);
  const [open, setOpen] = useState<number | null>(null);
  if (!images.length) return <p className="empty">这次会话还没有图片。Claude 读取图片、你粘贴截图发出后，会排在这里。</p>;
  const mine = images.filter((image) => image.who === "你发的").length;
  const locate = (i: number) => {
    const image = images[i];
    // 窄屏上窗格盖着消息流，先关掉才看得到。
    if (isNarrow()) store.closePane();
    locateInThread({ session: session.id, turn: image.turn, selector: image.selector });
  };
  return (
    <>
      <p className="pane-sum">
        {images.length} 张{mine ? ` · 你发的 ${mine} 张，Claude 读取 ${images.length - mine} 张` : " · 都是 Claude 读取的"}
      </p>
      <div className="image-grid">
        {images.map((image, i) => (
          <div key={`${image.selector}-${image.name}-${i}`} className="image-card">
            <LogThumb item={image} onOpen={() => setOpen(i)} />
            <div className="image-card-meta">
              <b title={image.name}>{image.name}</b>
              <span>
                第 {image.turnNo} 轮 · {image.who} · <button type="button" onClick={() => locate(i)}>定位</button>
              </span>
            </div>
          </div>
        ))}
      </div>
      {open !== null ? <Gallery items={images} start={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
