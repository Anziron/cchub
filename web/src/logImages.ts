/**
 * 日志里的图片（Claude 用 Read 看的图、粘贴发出的截图）：数据被 hubd 省掉时（见 protocol 的 `elide_base64`），
 * 按日志位置向 hubd 要（`images` 请求），取到后存进本机缓存（`imageCache.ts`），下次直接用。
 * 纯逻辑，不碰界面；发送由 store 注入。
 */
import type { ClientMsg } from "./generated/ClientMsg.ts";
import type { ImageData } from "./generated/ImageData.ts";
import { cachedImage, cacheImages } from "./imageCache.ts";
import type { ImageSource, Item, LogImage, MessageImage } from "./model.ts";

export type Fetched = { images: MessageImage[] } | { error: string };
export type Loaded = { image: MessageImage } | { error: string };

/** 旧 hubd 不认识 `images` 时回的报错（见 ws.rs 的 `serve`，前缀和 hostload.ts 的 `isUnsupported` 同一个约定）。 */
export const isImagesUnsupported = (message: string): boolean => message.startsWith("无法解析消息：unknown variant `images`");
export const OLD_SERVER = "服务端需要升级才能看这张图";

/** 本机缓存里同一行日志的图片存在一起，按这个键。 */
export const lineKey = (session: string, seq: number): string => `${session}@${seq}`;

/** 一张图在哪里能找到：自带的数据、本机缓存（`cacheId` 是发送时存的消息 ID）、会话日志里的位置。 */
export interface ImageRef {
  image: MessageImage;
  session?: string;
  source?: ImageSource;
  cacheId?: string;
  cacheIndex?: number;
}

/** 同一行同时只问一次 hubd；旧 hubd 不支持时不再问。 */
export class ImageFetcher {
  unsupported = false;
  private waiting = new Map<string, ((result: Fetched) => void)[]>();
  private send: (msg: ClientMsg) => Promise<unknown>;

  constructor(send: (msg: ClientMsg) => Promise<unknown>) {
    this.send = send;
  }

  fetch(session: string, seq: number): Promise<Fetched> {
    if (this.unsupported) return Promise.resolve({ error: OLD_SERVER });
    const key = lineKey(session, seq);
    return new Promise((resolve) => {
      const list = this.waiting.get(key);
      if (list) {
        list.push(resolve);
        return;
      }
      this.waiting.set(key, [resolve]);
      this.send({ type: "images", session, seq }).catch(() => this.settle(key, { error: "没连上服务器" }));
    });
  }

  /** hubd 的回复。取到的整行图片先存进本机缓存。 */
  receive(session: string, seq: number, images: ImageData[], error: string | null): void {
    if (error || !images.length) {
      this.settle(lineKey(session, seq), { error: error ?? "这一行里没有图片" });
      return;
    }
    const list = images.map((image) => ({ mediaType: image.media_type, data: image.data }));
    void cacheImages(lineKey(session, seq), list);
    this.settle(lineKey(session, seq), { images: list });
  }

  /** 旧 hubd 回了“不认识”：在等的都结束，之后不再问（重连的可能是升级过的，见 `reset`）。 */
  refuse(): void {
    this.unsupported = true;
    for (const key of [...this.waiting.keys()]) this.settle(key, { error: OLD_SERVER });
  }

  reset(): void {
    this.unsupported = false;
  }

  private settle(key: string, result: Fetched): void {
    const list = this.waiting.get(key);
    this.waiting.delete(key);
    list?.forEach((resolve) => resolve(result));
  }
}

/** 界面组件用的那一个（由 `Store` 建好后登记）；测试里没有登记时为 null，只找本机缓存。 */
let current: ImageFetcher | null = null;
export const registerFetcher = (fetcher: ImageFetcher): void => {
  current = fetcher;
};
export const activeFetcher = (): ImageFetcher | null => current;

/** 找一张图：自带数据 → 发送时存的本机缓存 → 按日志位置存的本机缓存 → 问 hubd。 */
export async function loadImage(ref: ImageRef, fetcher: ImageFetcher | null): Promise<Loaded> {
  if (ref.image.data) return { image: ref.image };
  if (ref.cacheId !== undefined) {
    const hit = await cachedImage(ref.cacheId, ref.cacheIndex ?? 0);
    if (hit) return { image: hit };
  }
  const { session, source } = ref;
  if (!session || !source) return { error: "这张图只存在发送它的设备上，这里看不到" };
  const hit = await cachedImage(lineKey(session, source.seq), source.index);
  if (hit) return { image: hit };
  if (!fetcher) return { error: "没连上服务器" };
  const fetched = await fetcher.fetch(session, source.seq);
  if ("error" in fetched) return fetched;
  const image = fetched.images[source.index];
  return image ? { image } : { error: "这一行里没有这张图" };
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

/**
 * 图片文件在不在这个会话的项目目录里。界面只显示项目里的图（比如生成的照片）；Claude 自己检查界面时截的图
 * 一般放在项目外（服务器上的临时目录），不显示也不去取。不知道项目目录时都算。
 */
export function inProject(path: string, cwd?: string): boolean {
  if (!cwd) return true;
  const root = cwd.replace(/[\\/]+$/, "");
  return path === root || path.startsWith(root + "/") || path.startsWith(root + "\\");
}

/**
 * 过程图：Claude 干活时自己截的图、抽的帧、检查用的缩略图。约定放在这类目录里（`work/`、`shots-*`、`check*`、
 * `review`、`sheets`、`frames`、以点开头的目录等），聊天记录和「图片」窗格都不显示（用户 2026-11-30 要求）。
 */
const PROCESS_DIR = /^(\.|work\d*$|tmp|temp|review|check|selfcheck|debug|shots?($|[-_])|screenshots?|截图|frames|sheets)/i;
export const isProcessImage = (path: string): boolean => path.split(/[\\/]/).slice(0, -1).some((dir) => PROCESS_DIR.test(dir));

/** 要不要显示：项目里的、不是过程图。路径从项目目录往下看，项目本身在 `work` 一类目录里也不受影响。 */
export function showImage(path: string, cwd?: string): boolean {
  if (!inProject(path, cwd)) return false;
  const root = (cwd ?? "").replace(/[\\/]+$/, "");
  return !isProcessImage(root && path.length > root.length ? path.slice(root.length + 1) : path);
}

/** 文件路径的最后一段。 */
export const baseName = (path: string): string => path.split(/[\\/]/).pop() || "图片";

/** 这次会话里出现过的图片，按先后：你粘贴发出的截图、Claude 用工具读过的项目里的图（被拦下的调用、项目外的图不算）。 */
export function sessionImages(items: Item[], session?: string, cwd?: string): PaneImage[] {
  const found: PaneImage[] = [];
  let turn = "";
  let turnNo = 0;
  for (const item of items) {
    if (item.kind === "user") {
      turn = item.id;
      turnNo++;
      item.images?.forEach((image, i, all) => {
        found.push({
          ref: { image, cacheId: item.id, cacheIndex: i, session, source: item.seq === undefined ? undefined : { seq: item.seq, index: i } },
          name: all.length > 1 ? `截图（${i + 1}）` : "截图",
          turn,
          turnNo,
          who: "你发的",
          selector: `.user[data-turn="${cssId(item.id)}"]`,
        });
      });
    } else if (item.kind === "tool" && item.images?.length && !item.blocked) {
      const path = typeof item.input.file_path === "string" ? item.input.file_path : "";
      if (!showImage(path, cwd)) continue;
      for (const entry of logItems(item.images, baseName(path), session)) {
        found.push({ ...entry, turn, turnNo, who: "Claude 读取", selector: `[data-anchor~="${cssId(item.id)}"]` });
      }
    }
  }
  return found;
}

/** 选择器里的 ID：工具 ID、uuid 只有字母数字和 `-_`，别的字符去掉，免得拼坏选择器。 */
const cssId = (id: string): string => id.replace(/[^\w-]/g, "");
