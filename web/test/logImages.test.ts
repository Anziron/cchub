// Claude 读过的图、粘贴的截图：记下日志位置和序号、「图片」窗格的列表、大图说明。取图见 imageCache.test.ts。
// 运行：node --test web/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { logItems, sessionImages, sizeLabel } from "../src/logImages.ts";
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
});

test("大图说明：原图尺寸和大小；多张时名字带序号", () => {
  assert.equal(sizeLabel(96066), "94 KB");
  assert.equal(sizeLabel(2851721), "2.7 MB");
  const [one] = logItems([{ mediaType: "image/png", data: "", width: 941, height: 1672, bytes: 2851721 }], "a.png");
  assert.equal(one.meta, "941×1672 · 2.7 MB");
  const two = logItems([{ mediaType: "image/png", data: "" }, { mediaType: "image/png", data: "" }], "a.png");
  assert.deepEqual(two.map((i) => [i.name, i.meta]), [["a.png（1）", undefined], ["a.png（2）", undefined]]);
});
