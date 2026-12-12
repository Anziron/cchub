// 输入框「协同」面板：对话里手动指定这个对话派活用的执行器、模型、强度（存在服务器上，见 collab.ts 开头）。
import { fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { collabButton, collabEfforts, collabModels, collabRows, deviceAgents, projectDevice, selectable, validModelName } from "../src/collab.ts";
import type { AgentInfo, SessionChoice } from "../src/agents.ts";
import { NEW_DRAFT } from "../src/nav.ts";
import { Store } from "../src/store.ts";

// 新会话几秒后刷新列表拿标题（setTimeout）：换成假时钟，测试不用等。settle 用的 setImmediate 不受影响。
beforeEach(() => {
  storage.clear();
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => mock.timers.reset());

const agent = (key: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  key, device: key.split("/")[0]!, exec: key.split("/")[1]!, enabled: true, model: "", effort: "", efforts: ["low", "medium", "high", "xhigh"],
  models: [{ id: "gpt-6.1-sol", notes: "复杂任务的默认" }], notes: "", scratch: "", online: true, login: "已登录",
  stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 }, ...extra,
});
const codex: SessionChoice = { exec: "codex", model: "", effort: "", fast: false };

test("项目在哪台设备：/mnt/<设备>/ 下的才有设备执行器，服务器上的目录没有", () => {
  assert.equal(projectDevice("/mnt/laptop/d/work"), "laptop");
  assert.equal(projectDevice("/root/notes"), null);
  assert.equal(projectDevice("/mnt"), null);
  assert.equal(projectDevice(undefined), null);
});

test("只列项目所在设备的执行器；停用、未登录、未安装的列出来但不能选", () => {
  const agents = [agent("desktop/codex"), agent("laptop/cursor", { login: "未登录" }), agent("laptop/codex"), agent("laptop/other", { enabled: false })];
  assert.deepEqual(deviceAgents(agents, "laptop").map((a) => a.key), ["laptop/cursor", "laptop/codex", "laptop/other"]);
  assert.deepEqual(deviceAgents(agents, "laptop").map(selectable), [false, true, false]);
  assert.equal(selectable(agent("laptop/codex", { login: "未安装" })), false);
  assert.equal(selectable(agent("laptop/codex", { login: "没检测过" })), true, "没检测过的让选，cc-exec 派的时候会再查");
});

test("面板的执行器行：在线、离线（派的活会排队）、不能选的原因；指定的执行器不在登记表了也列出来，能改掉", () => {
  const options = [
    agent("laptop/codex"), agent("laptop/cursor", { login: "未登录" }), agent("laptop/old", { enabled: false, login: "未登录" }),
    agent("laptop/far", { online: false }), agent("laptop/new", { online: null, login: "没检测过" }),
  ];
  assert.deepEqual(collabRows(options, null).map((r) => [r.exec, r.hint, r.disabled]), [
    ["codex", "在线", false], ["cursor", "未登录", true], ["old", "已停用", true], ["far", "设备离线，派的活会排队", false], ["new", "", false],
  ]);
  const gone = collabRows([agent("laptop/codex")], { ...codex, exec: "gemini" });
  assert.deepEqual(gone.map((r) => [r.exec, r.hint, r.disabled]), [["codex", "在线", false], ["gemini", "登记表里没有了", false]]);
});

test("模型列表：第一项“自动”，然后是登记表的模型和说明；自己填的不在列表里也列出来", () => {
  const a = agent("laptop/codex", { models: [{ id: "gpt-6.1-sol", notes: "复杂任务的默认" }, { id: "gpt-6.1-mini", notes: "" }] });
  assert.deepEqual(collabModels(a, ""), [
    { value: "", label: "自动", hint: "Claude 按难易选" },
    { value: "gpt-6.1-sol", label: "gpt-6.1-sol", hint: "复杂任务的默认" },
    { value: "gpt-6.1-mini", label: "gpt-6.1-mini", hint: "" },
  ]);
  assert.deepEqual(collabModels(a, "my-model").at(-1), { value: "my-model", label: "my-model", hint: "自己填的" });
  assert.deepEqual(collabModels(undefined, "").map((m) => m.value), [""], "登记表里没有这个执行器：只有“自动”");
});

test("强度档位：第一档“自动”，然后是执行器支持的强度；不支持强度的没有档位，登记表变了也看得到现在选的", () => {
  assert.deepEqual(collabEfforts(agent("laptop/codex", { efforts: ["low", "high"] }), "").map((e) => e.label), ["自动", "low", "high"]);
  assert.deepEqual(collabEfforts(agent("laptop/cursor", { efforts: [] }), ""), []);
  assert.deepEqual(collabEfforts(agent("laptop/codex", { efforts: ["low"] }), "max").map((e) => e.value), ["", "low", "max"]);
});

test("工具栏按钮：没指定是 null（显示“协同”）；指定了是执行器名，加上淡色的模型和强度，“自动”的不写", () => {
  assert.equal(collabButton(null), null);
  assert.deepEqual(collabButton(codex), { name: "codex", detail: "" });
  assert.deepEqual(collabButton({ ...codex, model: "gpt-6-luna", effort: "high" }), { name: "codex", detail: "gpt-6-luna · high" });
  assert.deepEqual(collabButton({ ...codex, effort: "high" }), { name: "codex", detail: "high" });
});

test("自己填的模型名和服务器的规矩一样：1 到 60 个字母、数字或 . _ : -", () => {
  for (const ok of ["gpt-6.1-sol", "a", "us.vendor.x:1", "m".repeat(60)]) assert.ok(validModelName(ok), ok);
  for (const bad of ["", "m".repeat(61), "has space", "a/b", "名字"]) assert.ok(!validModelName(bad), bad);
});

async function connected() {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  hub.emit({ type: "connection", state: "connected" });
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, features: ["fork"] });
  hub.emit({ type: "event", session: "s1", class: "durable", seq: 0, payload: JSON.stringify({ type: "system", subtype: "init", session_id: "claude-1", model: "opus" }) });
  return { hub, store, session: store.sessions.get("s1")! };
}

const sessionSets = (hub: ReturnType<typeof fakeHub>) => hub.of("agents").filter((m) => m.op === "session-set").map((m) => JSON.parse(m.body));

test("对话里的指定存到服务器（session-set，按会话 ID），消息原样发出，不再带标签", async () => {
  const { hub, store, session } = await connected();
  store.setCollab(session.id, codex);
  assert.deepEqual(sessionSets(hub), [{ session: "s1", value: codex }]);
  store.sendText(session, "查一下登录为什么失败");
  assert.equal(hub.users()[0]!.body.message.content, "查一下登录为什么失败");
  store.setCollab(session.id, null);
  assert.deepEqual(sessionSets(hub)[1], { session: "s1", value: null });
});

test("新会话页、还没开始的侧边对话里选的，开会话时先存到新会话的 ID 上，再启动", async () => {
  const { hub, store, session } = await connected();
  store.setCollab(NEW_DRAFT, codex);
  assert.equal(store.collabChoice(NEW_DRAFT), codex, "草稿的指定先记在窗口里");
  assert.equal(sessionSets(hub).length, 0);
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  const id = store.selected!;
  assert.deepEqual(sessionSets(hub), [{ session: id, value: codex }]);
  const order = hub.sent.map((m) => (m.type === "agents" ? `agents:${m.op}` : m.type));
  assert.ok(order.indexOf("agents:session-set") < order.indexOf("start"), "先存指定再启动：第一轮就用得上");
  assert.equal(store.collabChoice(NEW_DRAFT), null, "用掉了，新会话页回到没指定");

  const side = { ...codex, effort: "high" };
  store.setCollab(`side:${session.id}`, side);
  store.forkSession(session, "侧边问题");
  const fork = store.sideSession(session.id)!;
  assert.deepEqual(sessionSets(hub)[1], { session: fork.id, value: side });
});

test("开着的对话：面板显示服务器上的指定，第一次看时才去读", async () => {
  const { hub, store, session } = await connected();
  assert.equal(store.collabChoice(session.id), null);
  store.loadCollab(session.id);
  store.loadCollab(session.id);
  assert.equal(hub.of("agents").filter((m) => m.op === "session-get").length, 1);
  hub.emit({ type: "agents", op: "session-get", json: JSON.stringify({ version: 1, session: "s1", value: codex }), error: null });
  assert.deepEqual(store.collabChoice(session.id), codex);
  store.loadCollab(session.id);
  assert.equal(hub.of("agents").filter((m) => m.op === "session-get").length, 1, "读到了就不再问");
});
