// 输入框「协同」：按钮只写当前选的（自动 / 某一个 / 不找），点开是选单，“自动”那行照实写它会怎么做（存在服务器上，见 collab.ts 开头）。
import { fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { autoHint, collabButton, collabLabel, kindRows } from "../src/collab.ts";
import type { AgentInfo, AgentList, Collab, Participant } from "../src/agents.ts";
import { NEW_DRAFT } from "../src/nav.ts";
import { Store } from "../src/store.ts";

// 新会话几秒后刷新列表拿标题（setTimeout）：换成假时钟，测试不用等。settle 用的 setImmediate 不受影响。
beforeEach(() => {
  storage.clear();
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => mock.timers.reset());

const NOW = new Date(2026, 11, 14, 16, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const agent = (key: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  key, device: key.split("/")[0]!, exec: key.split("/")[1]!, enabled: true, model: "", effort: "", efforts: ["low", "medium", "high", "xhigh"],
  models: [], notes: "", scratch: "", online: true, login: "已登录", stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 },
  locked: [], version: "", billing: "subscription", pause: null, observed: null, talk: true, ...extra,
});
const withQuota = (used: number[], checkedAgo = 10): Partial<AgentInfo> => ({
  observed: {
    installed: true, version: "", login: "account", plan: "", provider: "", device_model: "", device_effort: "", install: "", quota_error: "", relay_error: "", error: "", probed_at: ago(5), models_at: "",
    quota: { allowed: null, plan: "", checked_at: ago(checkedAgo), windows: used.map((u, i) => ({ name: `窗口${i}`, used: u, minutes: 300, resets_at: null })) },
  },
});
const person = (agentKey: string, extra: Partial<Participant> = {}): Participant => ({
  agent: agentKey, exec: agentKey.split("/")[1]!, device: agentKey.split("/")[0]!, status: "done", running: false, task: "查一下", task_type: "讨论", talk: "", at: ago(3), updated: ago(2), count: 1, ...extra,
});
const AUTO: Collab = { mode: "auto" };
const only = (agentRef: string, model = "", effort = ""): Collab => ({ mode: "only", agent: agentRef, model, effort });

test("按钮只写当前选的：自动是两个人的图标加“自动”；只用某一个是它的标志和名字（写了设备的也只写种类）；不找是禁止图标加“不找”", () => {
  assert.deepEqual(collabButton(AUTO), { text: "自动", icon: "agents", logo: null });
  assert.deepEqual(collabButton(only("codex")), { text: "ChatGPT", icon: null, logo: "codex" });
  assert.deepEqual(collabButton(only("laptop/grok", "grok-4", "high")), { text: "Grok", icon: null, logo: "grok" });
  assert.deepEqual(collabButton({ mode: "none" }), { text: "不找", icon: "ban", logo: null });
});

test("悬停说明只说限制，不再列参与过谁；只用某一个时带上旧 exe 存的模型、强度", () => {
  assert.equal(collabLabel(AUTO), "协同：自动");
  assert.equal(collabLabel(only("codex", "gpt-6.1-sol", "high")), "协同：只用 ChatGPT（gpt-6.1-sol · high）");
  assert.equal(collabLabel(only("laptop/codex")), "协同：只用 laptop 的 ChatGPT");
  assert.equal(collabLabel({ mode: "none" }), "协同：这个对话不找别的智能体");
});

const list = (auto: boolean, agents: AgentInfo[]): Pick<AgentList, "settings" | "agents"> => ({ settings: { auto, daily_cap: 20, tz: "Asia/Shanghai", gate_model: "haiku" }, agents });

test("“自动”那行照实写：总开关关着是“点名才找”（界面带“去打开”）；开着写会派给谁、问谁（只算能用的，两台同种算一个）；都用不了、登记表没读到各有一句", () => {
  const all = [agent("laptop/codex"), agent("desktop/codex"), agent("laptop/grok", { enabled: false }), agent("server/antigravity")];
  assert.deepEqual(autoHint(list(false, all)), { text: "自动指派关着：你在消息里点名才找", off: true });
  assert.deepEqual(autoHint(list(true, all)), { text: "Claude 自己挑：派活给 ChatGPT，讨论问 ChatGPT、Antigravity", off: false });
  assert.deepEqual(autoHint(list(true, [agent("server/antigravity"), agent("laptop/codex", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } })])),
    { text: "Claude 自己挑：讨论问 Antigravity", off: false }, "暂停中的 ChatGPT 不算，没有能派活的就只写讨论");
  assert.deepEqual(autoHint(list(true, [agent("laptop/codex", { talk: false })])), { text: "Claude 自己挑：派活给 ChatGPT", off: false }, "不接讨论的只写派活");
  assert.deepEqual(autoHint(list(true, [agent("laptop/grok", { login: "未登录" })])), { text: "自动指派开着，但现在没有能用的智能体", off: false });
  assert.deepEqual(autoHint(undefined), { text: "Claude 按「设备」页的规矩挑", off: false }, "登记表还没读到");
});

test("选单里各家按种类一行（codex、grok、antigravity 在前，别的种类按名字排在后面），每行只写名字；这一种都用不了的写一个原因、不能选；选中的那种打勾", () => {
  const agents = [
    agent("laptop/qwen"), agent("laptop/codex", withQuota([25.4, 10])), agent("desktop/codex", { online: false }),
    agent("laptop/grok", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } }),
    agent("server/antigravity", { enabled: false }), agent("desktop/codex2", { exec: "codex", key: "desktop/codex2", billing: "metered", online: false }),
    agent("laptop/cursor"),
  ];
  assert.deepEqual(kindRows(agents, AUTO), [
    { kind: "codex", reason: "", disabled: false, checked: false },
    { kind: "grok", reason: "暂停中", disabled: true, checked: false },
    { kind: "antigravity", reason: "已停用", disabled: true, checked: false },
    { kind: "cursor", reason: "", disabled: false, checked: false },
    { kind: "qwen", reason: "", disabled: false, checked: false },
  ], "12-15 去掉的 cursor 不再排在前面");
  assert.equal(kindRows([agent("laptop/codex", { login: "未登录" })], AUTO)[0]!.reason, "未登录");
  assert.equal(kindRows([agent("laptop/codex", { login: "未登录" }), agent("desktop/codex")], AUTO)[0]!.reason, "", "有一台能用就能选");
  assert.deepEqual(kindRows(agents, only("laptop/codex")).filter((r) => r.checked).map((r) => r.kind), ["codex"], "写了设备的也认种类");
  const gone = kindRows([agent("laptop/codex")], only("grok"));
  assert.deepEqual(gone.at(-1), { kind: "grok", reason: "登记表里没有了", disabled: false, checked: true }, "只用的那种不在登记表了也列出来，好改掉");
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
const asks = (hub: ReturnType<typeof fakeHub>, op: string) => hub.of("agents").filter((m) => m.op === op).map((m) => JSON.parse(m.body));

test("对话里的限制存到服务器（session-set，按会话 ID，新格式；自动不存），马上显示；消息原样发出", async () => {
  const { hub, store, session } = await connected();
  store.setCollab(session.id, only("codex"));
  assert.deepEqual(sessionSets(hub), [{ session: "s1", value: { mode: "only", agent: "codex" } }]);
  assert.deepEqual(store.collab(session.id), only("codex"));
  store.sendText(session, "查一下登录为什么失败");
  assert.equal(hub.users()[0]!.body.message.content, "查一下登录为什么失败");
  store.setCollab(session.id, { mode: "none" });
  store.setCollab(session.id, AUTO);
  assert.deepEqual(sessionSets(hub).slice(1), [{ session: "s1", value: { mode: "none" } }, { session: "s1", value: null }]);
});

test("新会话页、还没开始的侧边对话里选的，开会话时先存到新会话的 ID 上，再启动；自动的不用存", async () => {
  const { hub, store, session } = await connected();
  assert.deepEqual(store.collab(NEW_DRAFT), AUTO);
  store.setCollab(NEW_DRAFT, { mode: "none" });
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "none" }, "草稿的限制先记在窗口里");
  assert.equal(sessionSets(hub).length, 0);
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  const id = store.selected!;
  assert.deepEqual(sessionSets(hub), [{ session: id, value: { mode: "none" } }]);
  const order = hub.sent.map((m) => (m.type === "agents" ? `agents:${m.op}` : m.type));
  assert.ok(order.indexOf("agents:session-set") < order.indexOf("start"), "先存限制再启动：第一轮就用得上");
  assert.deepEqual(store.collab(NEW_DRAFT), AUTO, "用掉了，新会话页回到自动");

  store.setCollab(`side:${session.id}`, only("grok"));
  store.forkSession(session, "侧边问题");
  const fork = store.sideSession(session.id)!;
  assert.deepEqual(sessionSets(hub)[1], { session: fork.id, value: { mode: "only", agent: "grok" } });

  store.setCollab(NEW_DRAFT, only("codex"));
  store.setCollab(NEW_DRAFT, AUTO);
  store.newSession("再来一个", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 2, "改回自动的草稿不用存");
});

test("断线时开新会话：草稿里选的限制留着，没发出去也不丢", async () => {
  const { hub, store } = await connected();
  store.setCollab(NEW_DRAFT, { mode: "none" });
  hub.emit({ type: "connection", state: "disconnected" });
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 0);
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "none" }, "重连后再开，限制还在");
});

test("开着的对话：一个请求读限制（participants，回复里带参与者，界面不再用）；在读时又要读的，回来后再读一次；草稿不读", async () => {
  const { hub, store, session } = await connected();
  assert.deepEqual(store.collab(session.id), AUTO);
  store.refreshCollab(session.id);
  store.refreshCollab(session.id);
  assert.deepEqual(asks(hub, "participants"), [{ session: "s1" }]);
  const p = person("laptop/codex", { running: true });
  hub.emit({ type: "agents", op: "participants", json: JSON.stringify({ version: 1, session: "s1", collab: { mode: "none" }, participants: [p] }), error: null });
  assert.deepEqual(store.collab(session.id), { mode: "none" });
  assert.equal(asks(hub, "participants").length, 2, "在读时又要读：回来后再读一次，拿到最新的");
  store.refreshCollab(NEW_DRAFT);
  store.refreshCollab(`side:${session.id}`);
  assert.equal(asks(hub, "participants").length, 2, "草稿没有会话 ID，不读");
});

test("去设备页：切到设备视图、选中那个智能体；不带就是总览", async () => {
  const { store } = await connected();
  store.openAgents("laptop/codex");
  assert.equal(store.view, "agents");
  assert.equal(store.agents.selected, "laptop/codex");
  store.openAgents();
  assert.equal(store.agents.selected, "auto");
});
