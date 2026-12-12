// 配置页的状态接进 Store 后的行为：读取、改配置、对话里的指定、旧 hubd、断线重连。用假 hub 驱动整个 Store。
import { fakeHub, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Store } from "../src/store.ts";

beforeEach(() => storage.clear());

const agent = (extra: object = {}) => ({
  key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "", effort: "", efforts: ["low", "high"], models: [], notes: "", scratch: "", online: true, login: "已登录",
  stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 }, ...extra,
});
const list = (settings: object = {}, agents: object[] = [agent()]) => JSON.stringify({ version: 1, settings: { auto: false, daily_cap: 20, tz: "Asia/Shanghai", gate_model: "haiku", ...settings }, used_today: 0, agents });
const reply = (op: string, json: string | null, error: string | null = null) => ({ type: "agents", op, json, error });

async function setup() {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  hub.emit({ type: "connection", state: "connected" });
  return { store, hub, agents: store.agents };
}

const requests = (hub: ReturnType<typeof fakeHub>) => hub.of("agents").map((m) => `${m.op} ${m.body}`.trim());

test("refresh 问 list、log、queue 各一次；在读的不重复问", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  agents.refresh();
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "log", "queue"]);
  assert.ok(agents.list.loading);
  hub.emit(reply("list", list()), reply("log", JSON.stringify({ version: 1, records: [{ id: "a", agent: "laptop/codex", at: "t" }] })), reply("queue", JSON.stringify({ version: 1, items: [] })));
  assert.ok(!agents.list.loading && agents.list.error === null);
  assert.equal(agents.list.data!.agents[0]!.key, "laptop/codex");
  assert.equal(agents.log.data!.length, 1);
  assert.deepEqual(agents.queue.data, []);
});

test("读不出来：保留上一次的结果并带错误；版本不对提示不匹配；再读时清掉错误", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit(reply("list", list()), reply("log", null, "cc-agents: 没安装"), reply("queue", JSON.stringify({ version: 2, items: [] })));
  assert.equal(agents.log.error, "cc-agents: 没安装");
  assert.equal(agents.queue.error, "服务器上的 cc-agents 和桌面端版本不匹配");
  agents.refresh();
  hub.emit(reply("list", null, "超时"));
  assert.equal(agents.list.error, "超时");
  assert.equal(agents.list.data!.settings.daily_cap, 20, "上一次的结果还在");
  assert.ok(agents.log.loading && agents.log.error === null, "再读时错误清掉");
});

test("改配置：保存中、成功用回复整份替换 list；失败按路径记原因", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit(reply("list", list()));
  agents.set("settings.daily_cap", 30);
  assert.deepEqual(agents.saveState("settings.daily_cap"), { saving: true, error: null });
  assert.equal(requests(hub).at(-1), `set ${JSON.stringify({ path: "settings.daily_cap", value: 30 })}`);
  hub.emit(reply("set", list({ daily_cap: 30 })));
  assert.equal(agents.list.data!.settings.daily_cap, 30);
  assert.deepEqual(agents.saveState("settings.daily_cap"), { saving: false, error: null });
  agents.set("settings.daily_cap", -1);
  hub.emit(reply("set", null, "cc-agents: settings.daily_cap 不能设成 -1"));
  assert.equal(agents.saveState("settings.daily_cap").error, "cc-agents: settings.daily_cap 不能设成 -1");
  assert.equal(agents.list.data!.settings.daily_cap, 30, "失败不动 list");
  agents.dismissSave("settings.daily_cap");
  assert.equal(agents.saveState("settings.daily_cap").error, null);
});

test("几个 set 一个个发：回复靠顺序对上路径", async () => {
  const { hub, agents } = await setup();
  agents.set("settings.auto", true);
  agents.set("agents.laptop/codex.enabled", false);
  assert.equal(hub.of("agents").length, 1, "第二个等第一个回复");
  hub.emit(reply("set", null, "不行"));
  assert.equal(agents.saveState("settings.auto").error, "不行");
  assert.equal(hub.of("agents").length, 2);
  assert.ok(agents.saveState("agents.laptop/codex.enabled").saving);
  hub.emit(reply("set", list({}, [agent({ enabled: false })])));
  assert.equal(agents.saveState("agents.laptop/codex.enabled").saving, false);
  assert.equal(agents.list.data!.agents[0]!.enabled, false);
});

test("对话里的指定：按回复里的 session 对应；出错时这个 op 在等的请求都报错", async () => {
  const { hub, agents } = await setup();
  agents.loadSession("s1");
  agents.loadSession("s2");
  assert.equal(requests(hub).at(-1), `session-get ${JSON.stringify({ session: "s2" })}`);
  hub.emit(reply("session-get", JSON.stringify({ version: 1, session: "s2", value: { exec: "codex", model: "", effort: "high", fast: false } })));
  assert.equal(agents.sessionChoice("s2").value!.effort, "high");
  assert.ok(agents.sessionChoice("s2").loaded && !agents.sessionChoice("s2").loading);
  assert.ok(agents.sessionChoice("s1").loading, "s1 还在等");
  hub.emit(reply("session-get", null, "cc-agents: 读不出"));
  assert.equal(agents.sessionChoice("s1").error, "cc-agents: 读不出");
  assert.equal(agents.sessionChoice("s2").error, null, "已经回来的不受影响");
  agents.setSession("s1", { exec: "codex", model: "", effort: "", fast: true });
  assert.ok(agents.sessionChoice("s1").saving);
  hub.emit(reply("session-set", JSON.stringify({ version: 1, session: "s1", value: { exec: "codex", model: "", effort: "", fast: true } })));
  assert.deepEqual([agents.sessionChoice("s1").saving, agents.sessionChoice("s1").value!.fast, agents.sessionChoice("s1").error], [false, true, null]);
  agents.setSession("s1", null);
  hub.emit(reply("session-set", JSON.stringify({ version: 1, session: "s1", value: null })));
  assert.equal(agents.sessionChoice("s1").value, null);
});

test("改对话里的指定：马上显示新的（下拉框不跳回去），保存失败时退回原来的并说原因", async () => {
  const { hub, agents } = await setup();
  const codex = { exec: "codex", model: "", effort: "", fast: false };
  agents.setSession("s1", codex);
  assert.deepEqual(agents.sessionChoice("s1").value, codex);
  hub.emit(reply("session-set", JSON.stringify({ version: 1, session: "s1", value: codex })));
  agents.setSession("s1", { ...codex, effort: "high" });
  assert.equal(agents.sessionChoice("s1").value!.effort, "high");
  hub.emit(reply("session-set", null, "cc-agents: 强度不对：'high'"));
  assert.deepEqual(agents.sessionChoice("s1").value, codex);
  assert.equal(agents.sessionChoice("s1").error, "cc-agents: 强度不对：'high'");
});

test("ensureList：还没有登记表时读一次；有了、正在读的不再问；refreshList 只重读登记表", async () => {
  const { hub, agents } = await setup();
  agents.ensureList();
  agents.ensureList();
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list"]);
  hub.emit(reply("list", list()));
  agents.ensureList();
  assert.equal(hub.of("agents").length, 1);
  agents.refreshList();
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "list"]);
});

test("旧 hubd：不弹全局错误，标成版本较旧，之后不再问；重连后再试", async () => {
  const { store, hub, agents } = await setup();
  agents.refresh();
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `agents`, expected one of `start`, `list`" });
  assert.equal(store.error, null);
  assert.ok(agents.unsupported);
  assert.equal(agents.list.loading, false);
  const sent = hub.of("agents").length;
  agents.refresh();
  agents.set("settings.auto", true);
  assert.equal(hub.of("agents").length, sent);
  agents.setOpen(true);
  hub.emit({ type: "connection", state: "disconnected" }, { type: "connection", state: "connected" });
  assert.ok(!agents.unsupported);
  assert.equal(hub.of("agents").length, sent + 3, "重连后配置页开着，重新读");
});

test("别的 hubd 报错照旧弹出", async () => {
  const { store, hub } = await setup();
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `usage2`, expected …" });
  assert.ok(store.error);
});

test("断线：在等的请求都标错误；连上后配置页开着才重新读", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  agents.set("settings.auto", true);
  agents.loadSession("s1");
  hub.emit({ type: "connection", state: "disconnected" });
  assert.deepEqual([agents.list.loading, agents.list.error], [false, "连接已断开"]);
  assert.equal(agents.saveState("settings.auto").error, "连接已断开");
  assert.equal(agents.sessionChoice("s1").error, "连接已断开");
  const sent = hub.of("agents").length;
  hub.emit({ type: "connection", state: "connected" });
  assert.equal(hub.of("agents").length, sent, "配置页没开不读");
  agents.setOpen(true);
  hub.emit({ type: "connection", state: "disconnected" }, { type: "connection", state: "connected" });
  assert.equal(hub.of("agents").length, sent + 3);
});

test("发送失败：这个请求标错误，不弹全局错误", async () => {
  const { store, hub, agents } = await setup();
  hub.failSends(true);
  agents.refresh();
  await settle();
  assert.equal(agents.list.error, "连接已断开");
  assert.equal(agents.list.loading, false);
  assert.equal(store.error, null);
});

test("选中项：只在内存里，登记表里没有了就回到自动指派", async () => {
  const { hub, agents } = await setup();
  agents.select("laptop/codex");
  assert.equal(agents.current, "auto", "登记表还没读到");
  hub.emit(reply("list", list()));
  assert.equal(agents.current, "laptop/codex");
  hub.emit(reply("list", list({}, [])));
  assert.equal(agents.current, "auto");
  agents.select("log");
  assert.equal(agents.current, "log");
});
