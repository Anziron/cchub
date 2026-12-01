/**
 * 日志里的图片（Claude 用 Read 看的图、粘贴发出的截图）：「图片」窗格的列表、大图查看器的条目和说明、取图用的键。
 * 纯逻辑，不碰界面和网络；按日志位置取图在 `imageCache.ts`。
 */
import type { ImageSource, Item, LogImage, MessageImage } from "./model.ts";

/** 旧 hubd 不认识 `images` 时回的报错（见 ws.rs 的 `serve`，前缀和 hostload.ts 的 `isUnsupported` 同一个约定）。 */
export const isImagesUnsupported = (message: string): boolean => message.startsWith("无法解析消息：unknown variant `images`");
export const OLD_SERVER = "服务端需要升级才能看这张图";

/** 一行日志的图片按这个键找（取图去重、窗口内存表）。 */
export const lineKey = (session: string, seq: number): string => `${session}@${seq}`;

/** 一张图在哪里能找到：自带的数据，或会话日志里的位置。 */
export interface ImageRef {
  image: MessageImage;
  session?: string;
  source?: ImageSource;
}

/** 大图查看器里的一张：怎么找到它、标题、尺寸等说明。 */
export interface GalleryItem {
  ref: ImageRef;
  name: string;
  meta?: string;
}

/** 字节数写成 KB / MB。 */
export const sizeLabel = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** 工具结果里的图片 → 大图查看器的条目。`name` 是文件名，说明里是原图尺寸和大小（CLI 给了才有）。 */
export function logItems(images: LogImage[], name: string, session?: string): GalleryItem[] {
  return images.map((image, i) => ({
    ref: { image, session, source: image.source },
    name: images.length > 1 ? `${name}（${i + 1}）` : name,
    meta: [image.width && image.height ? `${image.width}×${image.height}` : "", image.bytes ? sizeLabel(image.bytes) : ""].filter(Boolean).join(" · ") || undefined,
  }));
}

/** 「图片」窗格的一张：第几轮、谁的，以及在消息流里怎么找到它（`turn` 是那一轮的用户消息 ID）。 */
export interface PaneImage extends GalleryItem {
  turn: string;
  turnNo: number;
  who: "你发的" | "Claude 读取";
  selector: string;
}

/** 文件路径的最后一段。 */
export const baseName = (path: string): string => path.split(/[\\/]/).pop() || "图片";

/** 这次会话里出现过的图片，按先后：你粘贴发出的截图、Claude 用工具读过的图（被拦下的调用不算）。 */
export function sessionImages(items: Item[], session?: string): PaneImage[] {
  const found: PaneImage[] = [];
  let turn = "";
  let turnNo = 0;
  for (const item of items) {
    if (item.kind === "user") {
      turn = item.id;
      turnNo++;
      item.images?.forEach((image, i, all) => {
        found.push({
          ref: { image, session, source: item.seq === undefined ? undefined : { seq: item.seq, index: i } },
          name: all.length > 1 ? `截图（${i + 1}）` : "截图",
          turn,
          turnNo,
          who: "你发的",
          selector: `.user[data-turn="${cssId(item.id)}"]`,
        });
      });
    } else if (item.kind === "tool" && item.images?.length && !item.blocked) {
      const path = typeof item.input.file_path === "string" ? item.input.file_path : "";
      for (const entry of logItems(item.images, baseName(path), session)) {
        found.push({ ...entry, turn, turnNo, who: "Claude 读取", selector: `[data-anchor~="${cssId(item.id)}"]` });
      }
    }
  }
  return found;
}

/** 选择器里的 ID：工具 ID、uuid 只有字母数字和 `-_`，别的字符去掉，免得拼坏选择器。 */
const cssId = (id: string): string => id.replace(/[^\w-]/g, "");
