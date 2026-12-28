// 智能体页“添加 / 移除智能体”的纯逻辑：新字段读取（旧服务器缺字段不崩）、菜单里装在哪、走到哪一步怎么写、对话里写什么、通用图标的字。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addingFlag, addingSessionBody, addText, agentInitial, groupByDevice, otherNameProblem, parseAgentList, placeRow, removeText, validSel,
} from "../src/agents.ts";

const agent = (extra: object = {}) => ({
  key: "server/antigravity", device: "server", exec: "antigravity", enabled: true, model: "", effort: "", online: true, login: "已登录",
  tier: "write", company: false, works: true, ...extra,
});
const list = (extra: object = {}, agents: object[] = [agent()]) =>
  JSON.stringify({ version: 1, settings: { auto: true }, agents, ...extra });

test("旧服务器（没有 adding、addable_on、removable）：能读，不显示添加，不能移除", () => {
  const r = parseAgentList(list({ addable: [{ kind: "grok", shown: "Grok", ready: true, note: "" }] }));
  assert.equal(r.error, null);
  assert.deepEqual(r.value!.adding, []);
  assert.equal(r.value!.places, null);
  assert.equal(r.value!.agents[0]!.removable, false);
});

test("正在添加的、能加到哪：照服务器给的读；以前的标记没写装在哪、走到哪，当是在服务器上刚开始装", () => {
  const r = parseAgentList(list({
    adding: [{ key: "laptop/grok", device: "laptop", kind: "grok", shown: "Grok", session: "ag_laptop_grok_x1", started: "2026-12-23T10:00:00Z", step: "login" }, { kind: "x" }],
    addable_on: [{ device: "server", online: true, kinds: [{ kind: "chatgpt", ready: false, note: "服务器上还装不了" }] }, { device: "desktop", online: null, kinds: [] }],
  }, [agent({ removable: true })]));
  assert.equal(r.error, null);
  assert.deepEqual(r.value!.adding, [
    { key: "laptop/grok", shown: "Grok", session: "ag_laptop_grok_x1", started: "2026-12-23T10:00:00Z", step: "login" },
    { key: "server/x", shown: "x", session: "", started: "", step: "install" },
  ]);
  assert.deepEqual(r.value!.places, [{ device: "server", online: true, kinds: [{ kind: "chatgpt", shown: "chatgpt", ready: false, note: "服务器上还装不了" }] }, { device: "desktop", online: null, kinds: [] }]);
  assert.equal(r.value!.agents[0]!.removable, true);
});

test("新字段类型不对：报错而不是抛异常", () => {
  assert.ok(parseAgentList(list({ addable_on: "no" })).error);
  assert.ok(parseAgentList(list({ adding: [{ session: "s" }] })).error);
  assert.ok(parseAgentList(list({}, [agent({ removable: "yes" })])).error);
});

test("名字表带界面没见过的种类：读得进来", () => {
  const r = parseAgentList(list({ names: { "demo-agent": { shown: "Demo Agent", aliases: ["demo-agent"] } } }));
  assert.equal(r.value!.names["demo-agent"]!.shown, "Demo Agent");
});

test("添加菜单第一层，装在哪：服务器总能选；电脑写还能装哪几家；离线的、都装好了的灰着", () => {
  const kinds = [{ kind: "chatgpt", shown: "ChatGPT", ready: true, note: "" }, { kind: "grok", shown: "Grok", ready: true, note: "只能讨论" }];
  assert.deepEqual(placeRow({ device: "server", online: true, kinds: [] }), { label: "服务器", hint: "装这里，哪台电脑的项目都能做", disabled: false });
  assert.deepEqual(placeRow({ device: "laptop", online: true, kinds }), { label: "laptop", hint: "ChatGPT、Grok", disabled: false });
  assert.deepEqual(placeRow({ device: "laptop", online: null, kinds }), { label: "laptop", hint: "ChatGPT、Grok", disabled: false }, "在不在线查不到，不当离线");
  assert.deepEqual(placeRow({ device: "laptop", online: false, kinds }), { label: "laptop", hint: "离线，开机后再加", disabled: true });
  assert.deepEqual(placeRow({ device: "laptop", online: false, kinds: [] }), { label: "laptop", hint: "都装好了", disabled: true });
});

test("左栏“添加中”那行写走到哪一步；停了超过一天的说一声；时间读不懂的不算", () => {
  const now = Date.parse("2026-12-20T12:00:00Z"), day = 24 * 60 * 60_000;
  const flag = (step: string, ago: number | null) => addingFlag({ step, started: ago === null ? "" : new Date(now - ago).toISOString() }, now);
  assert.deepEqual(["install", "login", "check", "done", "以后加的"].map((s) => flag(s, 60_000).text), ["正在装", "等你登录", "正在检查", "正在检查", "正在检查"]);
  assert.deepEqual(flag("login", day + 1), { text: "停了一天多", stale: true });
  assert.deepEqual(flag("login", day), { text: "等你登录", stale: false });
  assert.deepEqual(flag("login", null), { text: "等你登录", stale: false });
});

test("正在添加的放进它那台设备的组里；那台上一家都还没有也有一组，在不在线不乱说", () => {
  const item = (key: string) => ({ key, shown: key, session: "", started: "", step: "install" });
  const laptop = agent({ key: "laptop/chatgpt", device: "laptop", exec: "chatgpt" }) as never;
  const groups = groupByDevice([laptop], [item("server/a"), item("laptop/grok"), item("desktop/grok")]);
  assert.deepEqual(groups.map((g) => [g.device, g.online, g.agents.length, g.adding.map((x) => x.key)]),
    [["desktop", null, 0, ["desktop/grok"]], ["laptop", true, 1, ["laptop/grok"]], ["server", null, 0, ["server/a"]]]);
});

test("正在添加的也能选中：点了添加就停在它那一页", () => {
  assert.equal(validSel("laptop/grok", []), "auto");
  assert.equal(validSel("laptop/grok", [{ key: "laptop/grok" }]), "laptop/grok");
});

test("“其他…”的名字：空的、带换行、太长不行；首尾空白去掉", () => {
  assert.ok(otherNameProblem("  "));
  assert.ok(otherNameProblem("a\nb"));
  assert.ok(otherNameProblem("x".repeat(41)));
  assert.equal(otherNameProblem(" Cursor "), null);
});

test("对话里写的话、记下是哪个对话在加", () => {
  assert.equal(addText("server", "Grok"), "把 Grok 加到服务器上");
  assert.equal(addText("laptop", " ChatGPT "), "把 ChatGPT 加到 laptop 上");
  assert.equal(removeText("Antigravity"), "把 Antigravity 从服务器上移除");
  assert.deepEqual(JSON.parse(addingSessionBody("laptop/grok", "s1")), { device: "laptop", kind: "grok", session: "s1" });
});

test("通用图标的字：显示名第一个字；没见过的种类用种类本身；空的是问号", () => {
  assert.equal(agentInitial("demo-agent"), "D");
  assert.equal(agentInitial("laptop/zed"), "Z");
  assert.equal(agentInitial("所谓"), "所");
  assert.equal(agentInitial(""), "?");
});
