// 取图（按日志位置向 hubd 要、断线后补发、旧 hubd）和窗口里的图片内存表。运行：node --test web/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMsg } from "../src/generated/ClientMsg.ts";
import { ImageFetcher, loadImage, MEMORY_LIMIT, readyImage, recallImage, rememberImage } from "../src/imageCache.ts";
import { isImagesUnsupported, OLD_SERVER } from "../src/logImages.ts";

const picture = (data: string) => ({ media_type: "image/png", data });

test("取图：同一行同时只问一次，回复后都拿到；出错照样结束等待", async () => {
  const sent: ClientMsg[] = [];
  const fetcher = new ImageFetcher(async (msg) => void sent.push(msg));
  const first = fetcher.fetch("s1", 300);
  const again = fetcher.fetch("s1", 300);
  const other = fetcher.fetch("s1", 600);
  assert.deepEqual(sent, [{ type: "images", session: "s1", seq: 300 }, { type: "images", session: "s1", seq: 600 }]);
  fetcher.receive("s1", 300, [picture("QQ==")], null);
  fetcher.receive("s1", 600, [], "这一行里没有图片");
  assert.deepEqual(await first, { images: [{ mediaType: "image/png", data: "QQ==" }] });
  assert.deepEqual(await again, await first);
  assert.deepEqual(await other, { error: "这一行里没有图片" });
});

test("旧 hubd 不认识 images：在等的都结束、之后不再问；重连后再试", async () => {
  const sent: ClientMsg[] = [];
  const fetcher = new ImageFetcher(async (msg) => void sent.push(msg));
  assert.ok(isImagesUnsupported("无法解析消息：unknown variant `images`, expected one of `start`"));
  assert.ok(!isImagesUnsupported("无法解析消息：unknown variant `host_load`"));
  const waiting = fetcher.fetch("s1", 1);
  fetcher.refuse();
  assert.deepEqual(await waiting, { error: OLD_SERVER });
  assert.deepEqual(await fetcher.fetch("s1", 2), { error: OLD_SERVER });
  assert.equal(sent.length, 1);
  fetcher.reconnected();
  void fetcher.fetch("s1", 2);
  assert.equal(sent.length, 2);
});

test("发不出去（没连上）时结束等待，下次还会再问", async () => {
  let fail = true;
  const fetcher = new ImageFetcher(async () => {
    if (fail) throw new Error("断线");
  });
  assert.deepEqual(await fetcher.fetch("s1", 1), { error: "没连上服务器" });
  fail = false;
  const again = fetcher.fetch("s1", 1);
  fetcher.receive("s1", 1, [picture("QQ==")], null);
  assert.ok("images" in (await again));
});

test("取图途中断线：重连后补发断线前发出、还没等到回复的；断线期间新要的由客户端留着，不重复发", async () => {
  const sent: number[] = [];
  const fetcher = new ImageFetcher(async (msg) => {
    if (msg.type === "images") sent.push(msg.seq);
  });
  const lost = fetcher.fetch("s1", 100); // 发出后连接断了，回复跟着丢了
  fetcher.disconnected();
  const later = fetcher.fetch("s1", 200); // 断线期间新要的：Rust 客户端留着，连上后自己发
  fetcher.reconnected();
  assert.deepEqual(sent, [100, 200, 100]);
  fetcher.receive("s1", 100, [picture("QQ==")], null);
  fetcher.receive("s1", 200, [picture("Qg==")], null);
  assert.ok("images" in (await lost));
  assert.ok("images" in (await later));
});

test("找图：自带数据直接用；取到整行后按序号挑；序号超出、没有来源时说明原因", async () => {
  const image = { mediaType: "image/png", data: "QQ==" };
  assert.deepEqual(await loadImage({ image }, null), { image });
  const fetcher = new ImageFetcher(async () => undefined);
  const empty = { mediaType: "image/png", data: "" };
  const second = loadImage({ image: empty, session: "s9", source: { seq: 40, index: 1 } }, fetcher);
  const missing = loadImage({ image: empty, session: "s9", source: { seq: 40, index: 5 } }, fetcher);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fetcher.receive("s9", 40, [picture("QQ=="), { media_type: "image/jpeg", data: "Qg==" }], null);
  assert.deepEqual(await second, { image: { mediaType: "image/jpeg", data: "Qg==" } });
  assert.ok("error" in (await missing));
  assert.ok("error" in (await loadImage({ image: empty }, fetcher)));
});

test("找图：这张图在那一行里数据是空的，说明原因，不拿同一行的别的图顶替", async () => {
  const fetcher = new ImageFetcher(async () => undefined);
  const empty = { mediaType: "image/png", data: "" };
  const first = loadImage({ image: empty, session: "s9", source: { seq: 41, index: 0 } }, fetcher);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fetcher.receive("s9", 41, [picture(""), picture("Qg==")], null);
  assert.ok("error" in (await first));
});

test("不用等的图：自带数据的、取过一次留在内存表里的马上就有（展开、收起后新的缩略图不先闪占位）", async () => {
  const image = { mediaType: "image/png", data: "QQ==" };
  assert.equal(readyImage({ image }), image);
  const ref = { image: { mediaType: "image/png", data: "" }, session: "s7", source: { seq: 70, index: 0 } };
  assert.equal(readyImage(ref), undefined);
  const fetcher = new ImageFetcher(async () => undefined);
  const loading = loadImage(ref, fetcher);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fetcher.receive("s7", 70, [picture("Qw==")], null);
  await loading;
  assert.deepEqual(readyImage(ref), { mediaType: "image/png", data: "Qw==" });
});

test("窗口里的图片内存表：合计超过上限时先删最久没用的", () => {
  const big = (tag: string) => ({ mediaType: "image/png", data: tag.repeat(Math.floor(MEMORY_LIMIT * 0.4)) });
  rememberImage("t@1#0", big("a"));
  rememberImage("t@2#0", big("b"));
  assert.ok(recallImage("t@1#0"), "刚用过 1，它成了最新的");
  rememberImage("t@3#0", big("c"));
  assert.equal(recallImage("t@2#0"), undefined);
  assert.ok(recallImage("t@1#0") && recallImage("t@3#0"));
});
