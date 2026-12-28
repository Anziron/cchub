import assert from "node:assert/strict";
import { test } from "node:test";
import { navigateHistory, threadHistory, type HistoryState } from "../src/history.ts";
import { apply, newThread } from "../src/model.ts";

const entries = ["早先的问题", "上一条问题"];
const step = (key: string, text: string, caret = text.length, state: HistoryState | null = null, history = entries, oneLine = !text.includes("\n")) =>
  navigateHistory(history, state, { key, text, selectionStart: caret, selectionEnd: caret, oneLine: () => oneLine });

test("光标在文字中间：上下键只移动光标，不换内容（只有一行也一样，正在翻历史也一样）", () => {
  assert.equal(step("ArrowUp", "改到一半的话", 3), undefined);
  assert.equal(step("ArrowUp", "第一行\n第二行", 2), undefined);
  const recalled = step("ArrowUp", "草稿")!;
  assert.equal(step("ArrowUp", recalled.text!, 2, recalled.state), undefined);
  assert.equal(step("ArrowDown", recalled.text!, 2, recalled.state), undefined);
  assert.equal(step("ArrowDown", recalled.text!, 0, recalled.state), undefined);
});

test("向上翻：空着、光标在最前面，或只有一行且光标在最后；自己写了几行（自动折行也算）时光标在最后先往上走一行", () => {
  assert.equal(step("ArrowUp", "")?.text, "上一条问题");
  assert.equal(step("ArrowUp", "一句话")?.text, "上一条问题");
  assert.equal(step("ArrowUp", "第一行\n第二行", 0)?.text, "上一条问题");
  assert.equal(step("ArrowUp", "第一行\n第二行"), undefined);
  assert.equal(step("ArrowUp", "折成两行的一长句", undefined, null, entries, false), undefined);
  assert.equal(navigateHistory(entries, null, { key: "ArrowUp", text: "选中", selectionStart: 0, selectionEnd: 1, oneLine: () => true }), undefined);
  assert.equal(step("ArrowUp", "没有历史", 0, null, []), undefined);
});

test("翻出来的几行没动过，光标在最后就接着翻", () => {
  const recalled = step("ArrowUp", "", 0, null, ["早先的问题", "第一行\n最后一行"])!;
  assert.equal(recalled.text, "第一行\n最后一行");
  assert.equal(step("ArrowUp", recalled.text!, undefined, recalled.state)?.text, "早先的问题");
});

test("在终端里粘贴的内容带 \\r：翻出来照输入框的写法，接着翻、翻回来都认得", () => {
  const recalled = step("ArrowUp", "草稿", undefined, null, ["早先的问题", "第一行\r最后一行\r\n"])!;
  assert.equal(recalled.text, "第一行\n最后一行\n");
  assert.equal(step("ArrowUp", recalled.text!, undefined, recalled.state)?.text, "早先的问题");
  assert.equal(step("ArrowDown", recalled.text!, undefined, recalled.state)?.text, "草稿");
});

test("翻出来又改过，就算你自己写的：按下不换掉它，往上从最近一条重新翻，翻回来改过的还在", () => {
  const recalled = step("ArrowUp", "", 0, null, ["早先的问题", "第一行\n最后一行"])!;
  assert.equal(step("ArrowUp", `${recalled.text}，再加一句`, undefined, recalled.state), undefined, "几行的先往上走一行");
  const edited = "上一条问题，再加一句";
  const { state } = step("ArrowUp", "")!;
  assert.equal(step("ArrowDown", edited, undefined, state), undefined);
  const again = step("ArrowUp", edited, undefined, state)!;
  assert.equal(again.text, "上一条问题");
  assert.deepEqual(step("ArrowDown", again.text!, undefined, again.state), { text: edited, state: null });
});

test("只有正在翻历史且光标在最后才向下翻，翻过最新一条恢复草稿", () => {
  const recalled = step("ArrowUp", "草稿")!;
  assert.equal(step("ArrowDown", "草稿"), undefined);
  assert.deepEqual(step("ArrowDown", recalled.text!, undefined, recalled.state), { text: "草稿", state: null });
});

test("连续重复只翻一次，到最早一条再按上保持原样", () => {
  const newest = step("ArrowUp", "", 0, null, ["早先的问题", "上一条问题", "上一条问题"])!;
  assert.equal(newest.text, "上一条问题");
  const oldest = step("ArrowUp", newest.text!, undefined, newest.state)!;
  assert.equal(oldest.text, "早先的问题");
  assert.deepEqual(step("ArrowUp", oldest.text!, undefined, oldest.state), { state: oldest.state });
  assert.equal(step("ArrowDown", oldest.text!, undefined, oldest.state)?.text, "上一条问题");
});

test("修饰键、输入法组字和其他按键不翻历史", () => {
  const input = { key: "ArrowUp", text: "", selectionStart: 0, selectionEnd: 0, oneLine: () => true };
  for (const key of ["shiftKey", "ctrlKey", "altKey", "metaKey", "isComposing"]) {
    assert.equal(navigateHistory(entries, null, { ...input, [key]: true }), undefined, key);
  }
  assert.equal(navigateHistory(entries, null, { ...input, key: "Enter" }), undefined);
  // 打开命令菜单时，由输入框先交给菜单处理方向键，见 commandMenu.test.ts。
});

test("正在翻阅时新消息不改变当前位置，下次从新消息开始", () => {
  const before = step("ArrowUp", "保留的草稿")!;
  const updated = [...entries, "另一台设备发来的问题"];
  const older = step("ArrowUp", before.text!, undefined, before.state, updated)!;
  assert.equal(older.text, "早先的问题");
  assert.equal(step("ArrowUp", "", 0, null, updated)?.text, "另一台设备发来的问题");
});

test("对话历史按主线程用户文字取值，包含命令和图文消息的文字", () => {
  const thread = newThread();
  const user = (uuid: string, content: unknown, extra = {}) =>
    apply(thread, JSON.stringify({ type: "user", uuid, message: { role: "user", content }, ...extra }));
  user("u1", "普通问题");
  user("result", [{ type: "tool_result", tool_use_id: "t", content: "工具结果" }]);
  user("meta", "注入文字", { isMeta: true });
  user("task", "<task-notification>任务已结束</task-notification>");
  user("sub", "子任务文字", { parent_tool_use_id: "agent" });
  user("u2", "<command-name>/context</command-name><command-args></command-args>");
  user("notice", "<local-command-stdout>命令输出</local-command-stdout>");
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } };
  user("u3", [image, { type: "text", text: "请看截图" }]);
  user("u4", [image]);
  thread.items.push({ kind: "user", id: "failed", text: "没发出去", state: "failed" });
  assert.deepEqual(threadHistory(thread), ["普通问题", "/context", "请看截图"]);
});
