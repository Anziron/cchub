// 设备页“添加 / 移除服务器上的智能体”的纯逻辑：新字段读取（旧服务器缺字段不崩）、添加菜单怎么排、“可能已放弃”、对话里写什么、通用图标的字。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADDING_STALE_MS, addingRows, addingSessionBody, addMenuItems, addSessionText, agentInitial, otherNameProblem, parseAgentList, parseOk,
  removeSessionText, withServerGroup, groupByDevice, type AddableItem,
} from "../src/agents.ts";

const agent = (extra: object = {}) => ({
  key: "server/antigravity", device: "server", exec: "antigravity", enabled: true, model: "", effort: "", online: true, login: "已登录",
  tier: "write", company: false, works: true, ...extra,
});
const list = (extra: object = {}, agents: object[] = [agent()]) =>
  JSON.stringify({ version: 1, settings: { auto: true }, agents, ...extra });

test("旧服务器（没有 adding、addable、removable）：能读，不显示添加，不能移除", () => {
  const r = parseAgentList(list());
  assert.equal(r.error, null);
  assert.deepEqual(r.value!.adding, []);
  assert.equal(r.value!.addable, null);
  assert.equal(r.value!.agents[0]!.removable, false);
});

test("新字段：adding、addable、removable 照服务器给的读；addable 给了空列表和没给不一样", () => {
  const r = parseAgentList(list({
    adding: [{ kind: "demo-agent", shown: "Demo Agent", session: "s1", started: "2026-12-19T10:00:00Z" }, { kind: "x" }],
    addable: [{ kind: "grok", shown: "Grok", ready: true, note: "" }, { kind: "codex", ready: false, note: "第 2 轮做完才能加" }],
  }, [agent({ removable: true })]));
  assert.equal(r.error, null);
  assert.equal(r.value!.agents[0]!.removable, true);
  assert.deepEqual(r.value!.adding[1], { kind: "x", shown: "x", session: "", started: "" }, "缺的字段补空，显示名用种类");
  assert.equal(r.value!.addable![1]!.shown, "codex");
  assert.equal(parseAgentList(list({ addable: [] })).value!.addable!.length, 0);
});

test("新字段类型不对：报错而不是抛异常", () => {
  assert.ok(parseAgentList(list({ addable: "no" })).error);
  assert.ok(parseAgentList(list({ adding: [{ session: "s" }] })).error);
  assert.ok(parseAgentList(list({}, [agent({ removable: "yes" })])).error);
});

test("名字表带界面没见过的种类：读得进来", () => {
  const r = parseAgentList(list({ names: { "demo-agent": { shown: "Demo Agent", aliases: ["demo-agent"] } } }));
  assert.equal(r.value!.names["demo-agent"]!.shown, "Demo Agent");
});

const addable: AddableItem[] = [
  { kind: "grok", shown: "Grok", ready: true, note: "" },
  { kind: "codex", shown: "ChatGPT", ready: false, note: "第 2 轮做完才能加" },
  { kind: "antigravity", shown: "Antigravity", ready: true, note: "" },
];

test("添加菜单：按服务器给的顺序；没就绪的灰着带原因；已在服务器上的不列；别的设备上有的照列", () => {
  const items = addMenuItems(addable, [{ device: "server", exec: "antigravity" }, { device: "laptop", exec: "grok" }]);
  assert.deepEqual(items.map((i) => [i.kind, i.disabled, i.note]), [["grok", false, ""], ["codex", true, "第 2 轮做完才能加"]]);
});

test("添加菜单：旧服务器（null）和空列表都是没有项", () => {
  assert.deepEqual(addMenuItems(null, []), []);
  assert.deepEqual(addMenuItems([], []), []);
});

test("添加中：超过一天写“可能已放弃”；有会话编号才写“看过程”；时间读不懂的不算放弃", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  const at = (ms: number) => new Date(now - ms).toISOString();
  const rows = addingRows([
    { kind: "a", shown: "A", session: "s1", started: at(60_000) },
    { kind: "b", shown: "B", session: "", started: at(60_000) },
    { kind: "c", shown: "C", session: "s3", started: at(ADDING_STALE_MS + 1) },
    { kind: "d", shown: "D", session: "", started: at(ADDING_STALE_MS) },
    { kind: "e", shown: "E", session: "s5", started: "" },
  ], now);
  assert.deepEqual(rows.map((r) => r.text), ["添加中 · 看过程", "添加中", "添加中（可能已放弃） · 看过程", "添加中", "添加中 · 看过程"]);
  assert.deepEqual(rows.map((r) => r.stale), [false, false, true, false, false]);
});

test("服务器上还一家都没有、第一家在添加：补一个服务器组；已有的不重复", () => {
  const adding = [{ kind: "a", shown: "A", session: "", started: "" }];
  const laptop = groupByDevice([agent({ key: "laptop/codex", device: "laptop", exec: "codex" }) as never]);
  assert.deepEqual(withServerGroup(laptop, adding).map((g) => g.device), ["laptop", "server"]);
  assert.equal(withServerGroup(laptop, []).length, 1);
  const both = withServerGroup(groupByDevice([agent() as never]), adding);
  assert.equal(both.length, 1);
});

test("“其他…”的名字：空的、带换行、太长不行；首尾空白去掉", () => {
  assert.ok(otherNameProblem("  "));
  assert.ok(otherNameProblem("a\nb"));
  assert.ok(otherNameProblem("x".repeat(41)));
  assert.equal(otherNameProblem(" Cursor "), null);
});

test("对话里写的话和 adding-session 的请求体", () => {
  assert.equal(addSessionText("Grok"), "把 Grok 加到服务器上（技能 add-agent）");
  assert.equal(addSessionText("  Cursor "), "把 Cursor 加到服务器上（技能 add-agent）");
  assert.equal(removeSessionText("Antigravity"), "把 Antigravity 从服务器上移除（技能 add-agent）");
  assert.deepEqual(JSON.parse(addingSessionBody("grok", "s1")), { kind: "grok", session: "s1" });
});

test("adding-session 的回复：{\"ok\": true} 才算记上了", () => {
  assert.equal(parseOk('{"ok": true}').error, null);
  assert.ok(parseOk('{"ok": false}').error);
  assert.ok(parseOk("not json").error);
});

test("通用图标的字：显示名第一个字；没见过的种类用种类本身；空的是问号", () => {
  assert.equal(agentInitial("demo-agent"), "D");
  assert.equal(agentInitial("laptop/zed"), "Z");
  assert.equal(agentInitial("所谓"), "所");
  assert.equal(agentInitial(""), "?");
});
