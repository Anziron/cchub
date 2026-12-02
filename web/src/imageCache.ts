/**
 * 找图：数据被 hubd 省掉的图（Claude 读过的图、粘贴发出的截图，见 protocol 的 `elide_base64`）按日志位置要
 * （`images` 请求）。Rust 客户端先查本机缓存目录（和会话内容同一个上限、位置，见 client/src/cache.rs），没有才问 hubd。
 * 窗口里另有一张内存表记着最近用过的图，重画时不用再取；合计不超过 `MEMORY_LIMIT`，超了删最久没用的。
 */
import type { ClientMsg } from "./generated/ClientMsg.ts";
import type { ImageData } from "./generated/ImageData.ts";
import { lineKey, OLD_SERVER, type ImageRef } from "./logImages.ts";
import type { MessageImage } from "./model.ts";

export type Fetched = { images: MessageImage[] } | { error: string };
export type Loaded = { image: MessageImage } | { error: string };

/** 窗口内存里图片表的上限，按 base64 长度算（用户 2026-12-01 定）。 */
export const MEMORY_LIMIT = 32 * 1024 * 1024;

/** 最近用过的排在最后（Map 按插入顺序）。 */
const memory = new Map<string, MessageImage>();
let memoryBytes = 0;

/** 记下一张图；合计超过上限时从最久没用的删起。 */
export function rememberImage(key: string, image: MessageImage): void {
  const old = memory.get(key);
  if (old) {
    memory.delete(key);
    memoryBytes -= old.data.length;
  }
  memory.set(key, image);
  memoryBytes += image.data.length;
  for (const [oldest, kept] of memory) {
    if (memoryBytes <= MEMORY_LIMIT) break;
    memory.delete(oldest);
    memoryBytes -= kept.data.length;
  }
}

/** 内存表里的那张；用到就算最近用过。 */
export function recallImage(key: string): MessageImage | undefined {
  const image = memory.get(key);
  if (image) {
    memory.delete(key);
    memory.set(key, image);
  }
  return image;
}

/** 清掉内存表（设置里清空本机缓存时；磁盘上的图由 Rust 客户端一起清）。 */
export function clearImages(): void {
  memory.clear();
  memoryBytes = 0;
}

/** 旧版把发出去的截图存在 WebView 的 IndexedDB（`cchub-images`）；现在图片都在本机缓存目录，旧库整个删掉。 */
export function dropLegacyImages(): void {
  if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase("cchub-images");
}

interface Waiting {
  session: string;
  seq: number;
  resolvers: ((result: Fetched) => void)[];
  /** 断线前发出的：回复可能跟着连接丢了，重连后补发。 */
  lost: boolean;
}

/** 按日志位置取图：同一行同时只问一次；断线后补发；旧 hubd 不支持时不再问。 */
export class ImageFetcher {
  unsupported = false;
  private waiting = new Map<string, Waiting>();
  private send: (msg: ClientMsg) => Promise<unknown>;

  constructor(send: (msg: ClientMsg) => Promise<unknown>) {
    this.send = send;
  }

  fetch(session: string, seq: number): Promise<Fetched> {
    if (this.unsupported) return Promise.resolve({ error: OLD_SERVER });
    const key = lineKey(session, seq);
    return new Promise((resolve) => {
      const waiting = this.waiting.get(key);
      if (waiting) {
        waiting.resolvers.push(resolve);
        return;
      }
      this.waiting.set(key, { session, seq, resolvers: [resolve], lost: false });
      this.post(key, session, seq);
    });
  }

  /** 回复：hubd 回的，或 Rust 客户端从本机缓存直接回的。 */
  receive(session: string, seq: number, images: ImageData[], error: string | null): void {
    const key = lineKey(session, seq);
    if (error || !images.length) {
      this.settle(key, { error: error ?? "这一行里没有图片" });
      return;
    }
    this.settle(key, { images: images.map((image) => ({ mediaType: image.media_type, data: image.data })) });
  }

  /** 旧 hubd 回了“不认识”：在等的都结束，之后不再问（重连的可能是升级过的，见 `reconnected`）。 */
  refuse(): void {
    this.unsupported = true;
    for (const key of [...this.waiting.keys()]) this.settle(key, { error: OLD_SERVER });
  }

  /** 连接断了：已经发出去的请求，回复可能跟着丢了。断线期间新要的由 Rust 客户端留着、连上后自己发，不算在内。 */
  disconnected(): void {
    for (const waiting of this.waiting.values()) waiting.lost = true;
  }

  /** 连上了（可能是升级过的 hubd）：再试取图，补发断线前没等到回复的请求。 */
  reconnected(): void {
    this.unsupported = false;
    for (const [key, waiting] of this.waiting) {
      if (!waiting.lost) continue;
      waiting.lost = false;
      this.post(key, waiting.session, waiting.seq);
    }
  }

  private post(key: string, session: string, seq: number): void {
    this.send({ type: "images", session, seq }).catch(() => this.settle(key, { error: "没连上服务器" }));
  }

  private settle(key: string, result: Fetched): void {
    const waiting = this.waiting.get(key);
    this.waiting.delete(key);
    waiting?.resolvers.forEach((resolve) => resolve(result));
  }
}

/** 界面组件用的那一个（由 `Store` 建好后登记）；测试里没有登记时为 null。 */
let current: ImageFetcher | null = null;
export const registerFetcher = (fetcher: ImageFetcher): void => {
  current = fetcher;
};
export const activeFetcher = (): ImageFetcher | null => current;

/** 内存表里一张图的键：哪一行、行里第几张。 */
const imageKey = (session: string, seq: number, index: number): string => `${lineKey(session, seq)}#${index}`;

/** 不用等就有的图：自带数据，或窗口内存表里有。展开、收起后新画的缩略图靠它直接显示，不先闪占位。 */
export function readyImage(ref: ImageRef): MessageImage | undefined {
  if (ref.image.data) return ref.image;
  return ref.session && ref.source ? recallImage(imageKey(ref.session, ref.source.seq, ref.source.index)) : undefined;
}

/** 找一张图：自带数据 → 窗口内存表 → 按日志位置取（Rust 客户端先查本机缓存，没有再问 hubd）。 */
export async function loadImage(ref: ImageRef, fetcher: ImageFetcher | null): Promise<Loaded> {
  const ready = readyImage(ref);
  if (ready) return { image: ready };
  const { session, source } = ref;
  if (!session || !source) return { error: "不知道这张图在日志里的位置，取不到" };
  const key = imageKey(session, source.seq, source.index);
  if (!fetcher) return { error: "没连上服务器" };
  const fetched = await fetcher.fetch(session, source.seq);
  if ("error" in fetched) return fetched;
  const image = fetched.images[source.index];
  if (!image) return { error: "这一行里没有这张图" };
  if (!image.data) return { error: "这张图的数据是空的" };
  rememberImage(key, image);
  return { image };
}
