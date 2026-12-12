import assert from "node:assert/strict";
import { test } from "node:test";
import { navigateHistory, threadHistory, type HistoryState } from "../src/history.ts";
import { apply, newThread } from "../src/model.ts";

const entries = ["早先的问题", "上一条问题"];
const step = (key: string, text: string, caret = text.length, state: HistoryState | null = null, history = entries) =>
  navigateHistory(history, state, { key, text, selectionStart: caret, selectionEnd: caret });

test("光标在第一行且没有选中文字才向上翻", () => {
  const draft = "第一行\n第二行";
  assert.equal(step("ArrowUp", draft, 3)?.text, "上一条问题");
  assert.equal(step("ArrowUp", draft, 4), undefined);
  assert.equal(navigateHistory(entries, null, { key: "ArrowUp", text: draft, selectionStart: 0, selectionEnd: 1 }), undefined);
  assert.equal(step("ArrowUp", draft, 0, null, []), undefined);
});

test("只有正在翻历史且光标在最后一行才向下翻", () => {
  const draft = "草稿";
  const recalled = step("ArrowUp", draft, 0, null, ["第一行\n最后一行"])!;
  assert.equal(step("ArrowDown", draft), undefined);
  assert.equal(step("ArrowDown", recalled.text!, 3, recalled.state), undefined);
  assert.equal(step("ArrowDown", recalled.text!, 4, recalled.state)?.text, draft);
});

test("连续重复只翻一次，到最早一条再按上保持原样，向下翻过最新一条恢复草稿", () => {
  const newest = step("ArrowUp", "", 0, null, ["早先的问题", "上一条问题", "上一条问题"])!;
  assert.equal(newest.text, "上一条问题");
  const oldest = step("ArrowUp", "改过的上一条", 0, newest.state)!;
  assert.equal(oldest.text, "早先的问题");
  assert.deepEqual(step("ArrowUp", "改过的最早一条", 0, oldest.state), { state: oldest.state });
  const later = step("ArrowDown", "改过的最早一条", 0, oldest.state)!;
  assert.equal(later.text, "上一条问题");
  assert.deepEqual(step("ArrowDown", later.text!, 0, later.state), { text: "", state: null });
});

test("修饰键、输入法组字和其他按键不翻历史", () => {
  const input = { key: "ArrowUp", text: "", selectionStart: 0, selectionEnd: 0 };
  for (const key of ["shiftKey", "ctrlKey", "altKey", "metaKey", "isComposing"]) {
    assert.equal(navigateHistory(entries, null, { ...input, [key]: true }), undefined, key);
  }
  assert.equal(navigateHistory(entries, null, { ...input, key: "Enter" }), undefined);
  // 打开命令菜单时，由输入框先交给菜单处理方向键，见 commandMenu.test.ts。
});

test("正在翻阅时新消息不改变当前位置，下次从新消息开始", () => {
  const before = step("ArrowUp", "保留的草稿")!;
  const updated = [...entries, "另一台设备发来的问题"];
  const older = step("ArrowUp", before.text!, 0, before.state, updated)!;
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
