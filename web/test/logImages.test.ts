// Claude 读过的图、粘贴的截图：记下日志位置、按位置向 hubd 要图、「图片」窗格的列表。运行：node --test web/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMsg } from "../src/generated/ClientMsg.ts";
import { ImageFetcher, inProject, isImagesUnsupported, isProcessImage, showImage, loadImage, logItems, OLD_SERVER, sessionImages, sizeLabel } from "../src/logImages.ts";
import { apply, newThread, type ToolItem } from "../src/model.ts";

const read = (id: string, file: string) =>
  JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id, name: "Read", input: { file_path: file } }] } });
const elided = { type: "base64", media_type: "image/jpeg", data: "", cchub_omitted: 90000 };
const readResult = (id: string, extra: object = {}) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "image", source: elided }] }] }, ...extra });

test("Read 图片的结果记下日志位置、序号，以及 CLI 给的原图尺寸和大小", () => {
  const thread = newThread();
  apply(thread, read("t1", "/mnt/pc/d/a.png"), [], 0);
  const file = { base64: "", type: "image/jpeg", originalSize: 96066, dimensions: { originalWidth: 1080, originalHeight: 1920 } };
  apply(thread, readResult("t1", { tool_use_result: { type: "image", file } }), [], 300);
  const tool = thread.items[0] as ToolItem;
  assert.equal(tool.result, "[图片]");
  assert.deepEqual(tool.images, [{ mediaType: "image/jpeg", data: "", source: { seq: 300, index: 0 }, width: 1080, height: 1920, bytes: 96066 }]);
});

test("一行里有多个工具结果：图片序号按整行数，和 hubd 的 line_images 一致；没有 seq 时不带来源", () => {
  const thread = newThread();
  apply(thread, read("a", "/x/1.png"));
  apply(thread, read("b", "/x/2.png"));
  const image = { type: "image", source: elided };
  const line = JSON.stringify({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "a", content: [image, { type: "text", text: "说明" }, image] },
    { type: "tool_result", tool_use_id: "b", content: [image] },
  ] } });
  apply(thread, line, [], 50);
  const [a, b] = thread.items as ToolItem[];
  assert.deepEqual(a.images?.map((i) => i.source), [{ seq: 50, index: 0 }, { seq: 50, index: 1 }]);
  assert.deepEqual(b.images?.map((i) => i.source), [{ seq: 50, index: 2 }]);
  // 不是单张图时不套用 tool_use_result 的尺寸。
  assert.equal(a.images?.[0].width, undefined);

  const old = newThread();
  apply(old, read("t1", "/x/1.png"));
  apply(old, readResult("t1"));
  assert.equal((old.items[0] as ToolItem).images?.[0].source, undefined);
});

test("没有图片的工具结果不多出 images 字段", () => {
  const thread = newThread();
  apply(thread, read("t1", "/x/a.py"), [], 0);
  apply(thread, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "读取 10 行" }] } }), [], 10);
  assert.equal("images" in thread.items[0], false);
});

test("粘贴截图的消息回传时记下 seq；其他消息不带", () => {
  const thread = newThread();
  apply(thread, JSON.stringify({ type: "user", uuid: "u1", message: { content: [{ type: "image", source: elided }, { type: "text", text: "看看" }] } }), [], 7);
  apply(thread, JSON.stringify({ type: "user", uuid: "u2", message: { content: "纯文字" } }), [], 99);
  assert.equal(thread.items[0].kind === "user" && thread.items[0].seq, 7);
  assert.equal("seq" in thread.items[1], false);
});

test("取图：同一行同时只问一次，回复后都拿到；出错照样结束等待", async () => {
  const sent: ClientMsg[] = [];
  const fetcher = new ImageFetcher(async (msg) => void sent.push(msg));
  const first = fetcher.fetch("s1", 300);
  const again = fetcher.fetch("s1", 300);
  const other = fetcher.fetch("s1", 600);
  assert.deepEqual(sent, [{ type: "images", session: "s1", seq: 300 }, { type: "images", session: "s1", seq: 600 }]);
  fetcher.receive("s1", 300, [{ media_type: "image/png", data: "QQ==" }], null);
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
  fetcher.reset();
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
  fetcher.receive("s1", 1, [{ media_type: "image/png", data: "QQ==" }], null);
  assert.ok("images" in (await again));
});

test("找图：自带数据直接用；取到整行后按序号挑；序号超出、没有来源时说明原因", async () => {
  const image = { mediaType: "image/png", data: "QQ==" };
  assert.deepEqual(await loadImage({ image }, null), { image });
  const fetcher = new ImageFetcher(async () => undefined);
  const empty = { mediaType: "image/png", data: "" };
  const second = loadImage({ image: empty, session: "s9", source: { seq: 40, index: 1 } }, fetcher);
  const missing = loadImage({ image: empty, session: "s9", source: { seq: 40, index: 5 } }, fetcher);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fetcher.receive("s9", 40, [{ media_type: "image/png", data: "QQ==" }, { media_type: "image/jpeg", data: "Qg==" }], null);
  assert.deepEqual(await second, { image: { mediaType: "image/jpeg", data: "Qg==" } });
  assert.ok("error" in (await missing));
  assert.ok("error" in (await loadImage({ image: empty }, fetcher)));
});

test("「图片」窗格：按先后列出粘贴的截图和读过的图，标出第几轮、谁的；被拦下的不算", () => {
  const thread = newThread();
  apply(thread, JSON.stringify({ type: "user", uuid: "u1", message: { content: [{ type: "image", source: elided }, { type: "text", text: "看看" }] } }), [], 0);
  apply(thread, read("t1", "C:\\pics\\a.png"), [], 10);
  apply(thread, readResult("t1"), [], 20);
  apply(thread, JSON.stringify({ type: "user", uuid: "u2", message: { content: "再看一张" } }), [], 30);
  apply(thread, read("t2", "/x/b.jpg"), [], 40);
  apply(thread, readResult("t2"), [], 50);
  const list = sessionImages(thread.items, "s1");
  assert.deepEqual(list.map((i) => [i.name, i.turnNo, i.who, i.turn]), [
    ["截图", 1, "你发的", "u1"],
    ["a.png", 1, "Claude 读取", "u1"],
    ["b.jpg", 2, "Claude 读取", "u2"],
  ]);
  assert.equal(list[1].selector, '[data-anchor~="t1"]');
  assert.deepEqual(list[0].ref.source, { seq: 0, index: 0 });
  assert.equal(list[0].ref.cacheId, "u1");
});

test("大图说明：原图尺寸和大小；多张时名字带序号", () => {
  assert.equal(sizeLabel(96066), "94 KB");
  assert.equal(sizeLabel(2851721), "2.7 MB");
  const [one] = logItems([{ mediaType: "image/png", data: "", width: 941, height: 1672, bytes: 2851721 }], "a.png");
  assert.equal(one.meta, "941×1672 · 2.7 MB");
  const two = logItems([{ mediaType: "image/png", data: "" }, { mediaType: "image/png", data: "" }], "a.png");
  assert.deepEqual(two.map((i) => [i.name, i.meta]), [["a.png（1）", undefined], ["a.png（2）", undefined]]);
});

test("只显示项目目录里的图：项目外的（Claude 检查界面的截图）不算；不知道项目目录时都算", () => {
  assert.ok(inProject("/mnt/pc/d/proj/out/a.png", "/mnt/pc/d/proj"));
  assert.ok(inProject("/mnt/pc/d/proj/a.png", "/mnt/pc/d/proj/"));
  assert.ok(!inProject("/mnt/pc/d/project2/a.png", "/mnt/pc/d/proj"));
  assert.ok(!inProject("/root/work/shot.png", "/mnt/pc/d/proj"));
  assert.ok(inProject("/root/work/shot.png", undefined));
  const thread = newThread();
  apply(thread, JSON.stringify({ type: "user", uuid: "u1", message: { content: [{ type: "image", source: elided }, { type: "text", text: "看看" }] } }), [], 0);
  apply(thread, read("t1", "/mnt/pc/d/proj/photo.png"), [], 10);
  apply(thread, readResult("t1"), [], 20);
  apply(thread, read("t2", "/srv/other/check.png"), [], 30);
  apply(thread, readResult("t2"), [], 40);
  assert.deepEqual(sessionImages(thread.items, "s1", "/mnt/pc/d/proj").map((i) => i.name), ["截图", "photo.png"]);
  assert.equal(sessionImages(thread.items, "s1").length, 3);
});

test("过程图不显示：work、shots-*、check*、review 等目录里的截图；成品目录照常", () => {
  for (const path of ["lingxing_auto/work/lsrep-20261130/shots-op/op-page.png", "拍照学习/review/a.jpg", "a/check1/x.png", "a/.cchub-paste-prev/out/x.png", "ai剪辑演示/work2/frames/f.jpg", "x/shots/a.png", "x/截图/a.png"]) {
    assert.ok(isProcessImage(path), path);
  }
  for (const path of ["拍照学习/作品/20261130-金顶墨镜/生成/01_三分线.png", "comfyui_tasks/20261128/out.png", "photos/shotgun.png", "workshop/a.png"]) {
    assert.ok(!isProcessImage(path), path);
  }
  // 只看项目目录往下的部分：项目本身放在 work 下也照常显示。
  assert.ok(showImage("/mnt/pc/d/work/proj/生成/a.png", "/mnt/pc/d/work/proj"));
  assert.ok(!showImage("/mnt/pc/d/work/proj/work/shots/a.png", "/mnt/pc/d/work/proj"));
  assert.ok(!showImage("/root/work/a.png", "/mnt/pc/d/proj"));
});
