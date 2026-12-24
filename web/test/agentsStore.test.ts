// 配置页的状态接进 Store 后的行为：读取、改配置、对话里的指定、旧 hubd、断线重连。用假 hub 驱动整个 Store。
import { fakeHub, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Store } from "../src/store.ts";

beforeEach(() => storage.clear());

const agent = (extra: object = {}) => ({
  key: "laptop/chatgpt", device: "laptop", exec: "chatgpt", enabled: true, model: "", effort: "", efforts: ["low", "high"], models: [], notes: "", scratch: "", online: true, login: "已登录",
  tier: "write", company: true, works: true,
  stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 }, ...extra,
});
const list = (settings: object = {}, agents: object[] = [agent()]) => JSON.stringify({ version: 1, settings: { auto: false, tz: "Asia/Shanghai", gate_model: "haiku", ...settings }, agents });
const reply = (op: string, json: string | null, error: string | null = null) => ({ type: "agents", op, json, error });

async function setup() {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  hub.emit({ type: "connection", state: "connected" });
  return { store, hub, agents: store.agents };
}

const requests = (hub: ReturnType<typeof fakeHub>) => hub.of("agents").map((m) => `${m.op} ${m.body}`.trim());

test("refresh 问 list、log、queue、changes、approvals 各一次（approvals 是总览“要你处理”的请示）；在读的不重复问", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  agents.refresh();
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "log", "queue", "changes", "approvals"]);
  assert.ok(agents.list.loading);
  hub.emit(reply("list", list()), reply("log", JSON.stringify({ version: 1, records: [{ id: "a", agent: "laptop/chatgpt", at: "t" }] })), reply("queue", JSON.stringify({ version: 1, items: [] })));
  assert.ok(!agents.list.loading && agents.list.error === null);
  assert.equal(agents.list.data!.agents[0]!.key, "laptop/chatgpt");
  assert.equal(agents.log.data!.length, 1);
  assert.deepEqual(agents.queue.data, []);
});

test("readLog 只重读派活记录；在读时又要，回来后再读一次", async () => {
  const { hub, agents } = await setup();
  agents.readLog();
  agents.readLog();
  assert.deepEqual(requests(hub), ["log"]);
  hub.emit(reply("log", JSON.stringify({ version: 1, records: [] })));
  assert.deepEqual(requests(hub), ["log", "log"]);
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
  assert.equal(agents.list.data!.settings.tz, "Asia/Shanghai", "上一次的结果还在");
  assert.ok(agents.log.loading && agents.log.error === null, "再读时错误清掉");
});

test("改配置：保存中、成功用回复整份替换 list；失败按路径记原因", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit(reply("list", list()));
  agents.set("settings.auto", true);
  assert.deepEqual(agents.saveState("settings.auto"), { saving: true, error: null });
  assert.equal(requests(hub).at(-1), `set ${JSON.stringify({ path: "settings.auto", value: true })}`);
  hub.emit(reply("set", list({ auto: true })));
  assert.equal(agents.list.data!.settings.auto, true);
  assert.deepEqual(agents.saveState("settings.auto"), { saving: false, error: null });
  agents.set("settings.auto", "yes");
  hub.emit(reply("set", null, "cc-agents: settings.auto 要是 true 或 false"));
  assert.equal(agents.saveState("settings.auto").error, "cc-agents: settings.auto 要是 true 或 false");
  assert.equal(agents.list.data!.settings.auto, true, "失败不动 list");
  agents.dismissSave("settings.auto");
  assert.equal(agents.saveState("settings.auto").error, null);
});

test("几个 set 一个个发：回复靠顺序对上路径", async () => {
  const { hub, agents } = await setup();
  agents.set("settings.auto", true);
  agents.set("agents.laptop/chatgpt.enabled", false);
  assert.equal(hub.of("agents").length, 1, "第二个等第一个回复");
  hub.emit(reply("set", null, "不行"));
  assert.equal(agents.saveState("settings.auto").error, "不行");
  assert.equal(hub.of("agents").length, 2);
  assert.ok(agents.saveState("agents.laptop/chatgpt.enabled").saving);
  hub.emit(reply("set", list({}, [agent({ enabled: false })])));
  assert.equal(agents.saveState("agents.laptop/chatgpt.enabled").saving, false);
  assert.equal(agents.list.data!.agents[0]!.enabled, false);
});

const participants = (session: string, collab: object, ps: object[] = []) => JSON.stringify({ version: 1, session, collab, participants: ps });
const chatgptOnly = { mode: "only", agent: "chatgpt", model: "", effort: "" };

test("参与者和限制：按回复里的 session 对应；出错时这个 op 在等的请求都报错", async () => {
  const { hub, agents } = await setup();
  agents.loadSession("s1");
  agents.loadSession("s2");
  assert.equal(requests(hub).at(-1), `participants ${JSON.stringify({ session: "s2" })}`);
  hub.emit(reply("participants", participants("s2", { mode: "only", agent: "chatgpt" }, [{ agent: "laptop/chatgpt", at: "2026-12-14T07:00:00Z" }])));
  const s2 = agents.sessionState("s2");
  assert.deepEqual([s2.collab, s2.participants.length, s2.loaded, s2.loading], [chatgptOnly, 1, true, false]);
  assert.ok(agents.sessionState("s1").loading, "s1 还在等");
  hub.emit(reply("participants", null, "cc-agents: 不认识的操作：participants"));
  assert.equal(agents.sessionState("s1").error, "cc-agents: 不认识的操作：participants");
  assert.equal(agents.sessionState("s2").error, null, "已经回来的不受影响");
});

test("改限制：马上显示新的；保存中读回来的参与者不盖掉正在存的限制；失败退回原来的并说原因", async () => {
  const { hub, agents } = await setup();
  agents.setSession("s1", chatgptOnly as never);
  assert.equal(requests(hub).at(-1), `session-set ${JSON.stringify({ session: "s1", value: { mode: "only", agent: "chatgpt" } })}`);
  assert.deepEqual(agents.sessionState("s1").collab, chatgptOnly);
  agents.loadSession("s1");
  hub.emit(reply("participants", participants("s1", { mode: "auto" })));
  assert.deepEqual(agents.sessionState("s1").collab, chatgptOnly, "保存中不被读回来的旧值盖掉");
  hub.emit(reply("session-set", JSON.stringify({ version: 1, session: "s1", value: { exec: "chatgpt", model: "", effort: "", fast: false }, collab: { mode: "only", agent: "chatgpt" } })));
  assert.deepEqual([agents.sessionState("s1").saving, agents.sessionState("s1").error], [false, null]);
  agents.setSession("s1", { mode: "none" });
  assert.deepEqual(agents.sessionState("s1").collab, { mode: "none" });
  hub.emit(reply("session-set", null, "cc-agents: 写不进去"));
  assert.deepEqual(agents.sessionState("s1").collab, chatgptOnly);
  assert.equal(agents.sessionState("s1").error, "cc-agents: 写不进去");
});

test("连续改两次限制：第一次的回复不提前结束保存、不闪回；第二次失败时退回服务器上已经存下的第一次", async () => {
  const { hub, agents } = await setup();
  agents.setSession("s1", chatgptOnly as never);
  agents.setSession("s1", { mode: "none" });
  hub.emit(reply("session-set", JSON.stringify({ version: 1, session: "s1", value: null, collab: { mode: "only", agent: "chatgpt" } })));
  assert.deepEqual([agents.sessionState("s1").collab, agents.sessionState("s1").saving], [{ mode: "none" }, true], "第二次还在存：仍显示刚选的");
  agents.loadSession("s1");
  hub.emit(reply("participants", participants("s1", { mode: "only", agent: "chatgpt" })));
  assert.deepEqual(agents.sessionState("s1").collab, { mode: "none" }, "保存中读回来的不盖掉");
  hub.emit(reply("session-set", null, "cc-agents: 写不进去"));
  assert.deepEqual(agents.sessionState("s1").collab, chatgptOnly, "退回服务器上存下的那次");
  assert.deepEqual([agents.sessionState("s1").saving, agents.sessionState("s1").error], [false, "cc-agents: 写不进去"]);
});

test("撤销、交回托管和改配置排成一队一个个发；成功用回复替换登记表、重读托管记录；失败就近报错", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit(reply("list", list()), reply("log", JSON.stringify({ version: 1, records: [] })), reply("queue", JSON.stringify({ version: 1, items: [] })), reply("changes", JSON.stringify({ version: 1, changes: [] })));
  const changesReads = () => hub.of("agents").filter((m) => m.op === "changes").length;
  agents.undo("c1");
  agents.unlock("laptop/chatgpt", "model");
  agents.set("agents.laptop/chatgpt.notes", "说明");
  assert.equal(requests(hub).at(-1), `undo ${JSON.stringify({ id: "c1" })}`);
  assert.ok(agents.saveState("undo:c1").saving && agents.saveState("unlock:laptop/chatgpt.model").saving);
  hub.emit(reply("undo", list({}, [agent({ model: "gpt-6.2-sol" })])));
  assert.equal(agents.list.data!.agents[0]!.model, "gpt-6.2-sol");
  assert.deepEqual(agents.saveState("undo:c1"), { saving: false, error: null });
  assert.equal(changesReads(), 2, "撤销成功后重读托管记录");
  assert.ok(requests(hub).includes(`unlock ${JSON.stringify({ agent: "laptop/chatgpt", field: "model" })}`), "接着发下一个");
  hub.emit(reply("unlock", null, "cc-agents: 没有这一项：laptop/chatgpt"));
  assert.equal(agents.saveState("unlock:laptop/chatgpt.model").error, "cc-agents: 没有这一项：laptop/chatgpt");
  assert.equal(agents.list.data!.agents[0]!.model, "gpt-6.2-sol", "失败不动登记表");
  hub.emit(reply("set", list({}, [agent({ notes: "说明" })])));
  assert.equal(agents.saveState("agents.laptop/chatgpt.notes").saving, false);
  hub.emit(reply("changes", JSON.stringify({ version: 1, changes: [{ id: "c1", at: "2026-12-14T07:00:00Z", path: "agents.laptop/chatgpt.model", old: "a", new: "b", by: "managed" }] })));
  assert.equal(changesReads(), 3, "托管记录在读时又改了：回来后再读一次");
  assert.equal(agents.changes.data!.length, 1);
});

test("讨论原话：按编号读，回复按 id 对应；出错时在等的都报错；再读时保留上一次的", async () => {
  const { hub, agents } = await setup();
  agents.loadTalk("t-1");
  agents.loadTalk("t-1");
  agents.loadTalk("t-2");
  assert.deepEqual(hub.of("agents").filter((m) => m.op === "talk").map((m) => JSON.parse(m.body).id), ["t-1", "t-2"]);
  const talk = (id: string) => JSON.stringify({ version: 1, id, session: "s1", rounds: [{ round: 1, question: "分文件还是 SQLite？", agents: ["laptop/chatgpt"], answers: [] }] });
  hub.emit(reply("talk", talk("t-2")));
  assert.equal(agents.talk("t-2").data!.rounds[0]!.question, "分文件还是 SQLite？");
  assert.ok(agents.talk("t-1").loading);
  hub.emit(reply("talk", null, "cc-agents: 没有讨论 t-1"));
  assert.deepEqual([agents.talk("t-1").loading, agents.talk("t-1").error], [false, "cc-agents: 没有讨论 t-1"]);
  assert.equal(agents.talk("t-2").error, null);
  agents.loadTalk("t-2");
  assert.ok(agents.talk("t-2").loading && agents.talk("t-2").data, "再读时保留上一次的");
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
  assert.equal(hub.of("agents").length, sent + 5, "重连后配置页开着，重新读（list、log、queue、changes、approvals）");
});

test("服务器没装登记表（别人自己装的 hubd 没有 cc-agents）：「设备」页不显示，正停在那页就回到会话；重连时问一次，装上了就又有了", async () => {
  for (const said of ["服务器没有配置登记表命令", "Failed to find executable cc-agents: No such file or directory"]) {
    storage.clear();
    const { store, hub, agents } = await setup();
    store.openAgents();
    agents.setOpen(true);
    agents.refresh();
    hub.emit(reply("list", null, said));
    assert.deepEqual([agents.absent, store.view, agents.list.loading], [true, "home", false], said);
    agents.setOpen(false);
    const asked = requests(hub).length;
    agents.ensureList();
    agents.loadSession("s1");
    assert.equal(requests(hub).length, asked, "知道没有了就不再问");
    hub.emit({ type: "connection", state: "disconnected" }, { type: "connection", state: "connected" });
    assert.ok(agents.absent, "重连后还没读到之前照旧不显示，不闪一下");
    assert.deepEqual(requests(hub).slice(asked), ["list"]);
    hub.emit(reply("list", list()));
    assert.equal(agents.absent, false);
  }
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
  agents.loadTalk("t-1");
  hub.emit({ type: "connection", state: "disconnected" });
  assert.deepEqual([agents.list.loading, agents.list.error], [false, "连接已断开"]);
  assert.equal(agents.saveState("settings.auto").error, "连接已断开");
  assert.equal(agents.sessionState("s1").error, "连接已断开");
  assert.deepEqual([agents.talk("t-1").loading, agents.talk("t-1").error], [false, "连接已断开"]);
  const sent = hub.of("agents").length;
  hub.emit({ type: "connection", state: "connected" });
  assert.equal(hub.of("agents").length, sent, "配置页没开不读");
  agents.setOpen(true);
  hub.emit({ type: "connection", state: "disconnected" }, { type: "connection", state: "connected" });
  assert.equal(hub.of("agents").length, sent + 5, "list、log、queue、changes、approvals");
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
  agents.select("laptop/chatgpt");
  assert.equal(agents.current, "auto", "登记表还没读到");
  hub.emit(reply("list", list()));
  assert.equal(agents.current, "laptop/chatgpt");
  hub.emit(reply("list", list({}, [])));
  assert.equal(agents.current, "auto");
  agents.select("log");
  assert.equal(agents.current, "log");
});

test("第二层（右边原地打开）：开在当前选中的那一项里；换选中项、去设备页就关掉；那个智能体从登记表里没了就回到总览，第二层也不在了", async () => {
  const { store, hub, agents } = await setup();
  hub.emit(reply("list", list()));
  agents.select("laptop/chatgpt");
  assert.equal(agents.layer, null);
  agents.openLayer("model");
  assert.equal(agents.layer, "model");
  agents.closeLayer();
  assert.equal(agents.layer, null, "顶上的路径点回第一层");
  agents.openLayer("log");
  agents.select("auto");
  assert.equal(agents.layer, null, "换选中项就关掉");
  agents.openLayer("rules");
  assert.equal(agents.layer, "rules", "总览也有第二层（派活规矩）");
  store.openAgents();
  assert.equal(agents.layer, null, "「协同」的“去设备页”打开的是总览第一层");
  agents.openLayer("rules");
  store.openAgents("laptop/chatgpt");
  assert.equal(agents.layer, null, "从「协同」点进来是第一层");
  agents.openLayer("changes");
  hub.emit(reply("list", list({}, [])));
  assert.equal(agents.current, "auto");
  assert.equal(agents.layer, null, "智能体没了：回到总览，不带着它的第二层");
});

test("第二层：登记表还没读到时打开的（点通知、demo 参数），读到后照样开着；选中的智能体没了、回到总览时打开的是总览的", async () => {
  const { hub, agents } = await setup();
  agents.select("laptop/chatgpt");
  agents.openLayer("model");
  hub.emit(reply("list", list()));
  assert.equal(agents.layer, "model");
  agents.select("gone/x");
  assert.equal(agents.current, "auto");
  agents.openLayer("rules");
  assert.equal(agents.layer, "rules", "页面上显示的是总览，点“派活规矩”开的就是总览的第二层");
});

test("旧 hubd 时改配置、撤销：不发请求，就近说服务器版本较旧（撤销框、马上恢复不会悄悄没反应）", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `agents`, expected one of `start`, `list`" });
  const sent = hub.of("agents").length;
  agents.undo("c1");
  agents.set("settings.auto", true);
  assert.equal(hub.of("agents").length, sent);
  assert.deepEqual(agents.saveState("undo:c1"), { saving: false, error: "服务器版本较旧，升级 hubd 后可用" });
  assert.equal(agents.saveState("settings.auto").error, "服务器版本较旧，升级 hubd 后可用");
});

test("同一条改动两处同时撤销（暂停横幅的马上恢复和撤销框）：前一次回来时还算在保存，最后一次的结果才算", async () => {
  const { hub, agents } = await setup();
  hub.emit(reply("list", list()));
  agents.undo("c1");
  agents.undo("c1");
  hub.emit(reply("undo", list()));
  assert.deepEqual(agents.saveState("undo:c1"), { saving: true, error: null }, "第二次还在排队");
  hub.emit(reply("undo", null, "cc-agents: 这条已经撤销过了"));
  assert.deepEqual(agents.saveState("undo:c1"), { saving: false, error: "cc-agents: 这条已经撤销过了" });
});


// ---- 12-16 待批准（服务器上的智能体拿不准的事，plans/agents-open.md 轮 2） ----

const approvalRec = (extra: object = {}) => ({
  id: "a-20261216-061130-0f1e2d", created: "2026-12-16T06:11:30Z", expires: "2026-12-16T06:21:30Z", status: "pending", agent: "server/antigravity",
  run: "20261216-061002-a1b2c3", session: "s1", project: "", where: "device", what: "git push", why: "拿不准", category: "", ...extra,
});
const approvalsReply = (...recs: object[]) => reply("approvals", JSON.stringify({ version: 1, approvals: recs }));
const A1 = "a-20261216-061130-0f1e2d";
const A2 = "a-20261216-061200-bbbbbb";

test("待批准：一次读全部（回复里没有会话，按会话分开问对不上），在读时又要的回来后再读一次；按会话取", async () => {
  const { hub, agents } = await setup();
  agents.readApprovals();
  agents.readApprovals();
  assert.deepEqual(requests(hub), ["approvals"]);
  hub.emit(approvalsReply(approvalRec(), approvalRec({ id: A2, session: "s2" })));
  assert.deepEqual(requests(hub), ["approvals", "approvals"], "在读时又要的，回来后再读一次");
  assert.deepEqual(agents.approvalsOf("s1").map((a) => a.id), [A1]);
  assert.deepEqual(agents.approvalsOf("s3"), []);
});

test("点卡片：decide 发编号和决定、在保存；回复按 id 对上、用回复里的那一条替换（没改成的照回复显示谁定的）；出错的回复没有 id，在等的都报错", async () => {
  const { hub, agents } = await setup();
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec(), approvalRec({ id: A2 })));
  agents.decide(A1, "allow");
  agents.decide(A2, "deny");
  assert.deepEqual(requests(hub).slice(-2), [`decide {"id":"${A1}","decision":"allow"}`, `decide {"id":"${A2}","decision":"deny"}`]);
  assert.ok(agents.decision(A1).saving);
  hub.emit(reply("decide", JSON.stringify({ ok: false, ...approvalRec({ id: A2, status: "allowed", by: "bot", decided_at: "2026-12-16T06:12:30Z" }) })));
  assert.deepEqual(agents.decision(A2), { saving: false, error: null });
  assert.deepEqual([agents.approvalsOf("s1").find((a) => a.id === A2)!.status, agents.approvalsOf("s1").find((a) => a.id === A2)!.by], ["allowed", "bot"]);
  assert.ok(agents.decision(A1).saving, "另一个还在等");
  hub.emit(reply("decide", null, "cc-agents: 出错了"));
  assert.deepEqual(agents.decision(A1), { saving: false, error: "cc-agents: 出错了" });
  assert.equal(agents.approvalsOf("s1").find((a) => a.id === A1)!.status, "pending");
});

test("点卡片时没连上、断线：就近报错；旧 hubd 不发请求、说服务器版本较旧", async () => {
  const { hub, agents } = await setup();
  agents.decide(A1, "allow");
  hub.emit({ type: "connection", state: "disconnected" });
  assert.equal(agents.decision(A1).error, "连接已断开");
  agents.decide(A1, "deny");
  assert.equal(agents.decision(A1).error, "没有连上服务器");
  hub.emit({ type: "connection", state: "connected" });
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `agents`, expected one of `start`" });
  const before = requests(hub).length;
  agents.decide(A1, "allow");
  assert.equal(requests(hub).length, before);
  assert.equal(agents.decision(A1).error, "服务器版本较旧，升级 hubd 后可用");
});

test("服务器上的 cc-agents 还不认 approvals（旧版）：之后不再问（免得群聊里每 3 秒白跑一次），重连后再试", async () => {
  const { hub, agents } = await setup();
  agents.readApprovals();
  hub.emit(reply("approvals", null, "cc-agents: 不认识的操作：approvals"));
  agents.readApprovals();
  assert.deepEqual(requests(hub), ["approvals"]);
  hub.emit({ type: "connection", state: "disconnected" }, { type: "connection", state: "connected" });
  agents.readApprovals();
  assert.deepEqual(requests(hub), ["approvals", "approvals"]);
});

test("待批准读回来和上一次一模一样：不换掉原来的列表（卡片不用重画）", async () => {
  const { hub, agents } = await setup();
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec()));
  const first = agents.approvals.data;
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec()));
  assert.equal(agents.approvals.data, first);
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec({ status: "allowed", by: "bot" })));
  assert.notEqual(agents.approvals.data, first);
});

test("读到过还在等你点的请示记下来（seen），定了以后也算；一读到就已经定了的不算", async () => {
  const { hub, agents } = await setup();
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec(), approvalRec({ id: A2, status: "allowed", by: "bot", decided_at: "2026-12-16T06:12:30Z" })));
  assert.deepEqual([agents.seen(A1), agents.seen(A2)], [true, false]);
  agents.readApprovals();
  hub.emit(approvalsReply(approvalRec({ status: "denied", by: "ui", decided_at: "2026-12-16T06:13:00Z" })));
  assert.equal(agents.seen(A1), true, "定了以后照样算看到过");
});

test("刚点了“添加”：马上算在添加，服务器记上之前读回来没有它、页面也不跳走；记上后照服务器的；登记好了还在这一页", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  agents.select("laptop/grok");
  agents.add("laptop/grok", "Grok", "ag_laptop_grok_x1");
  const here = () => [agents.current, agents.adding.map((a) => [a.key, a.step]), agents.saveState("adding").saving];
  assert.deepEqual(here(), ["laptop/grok", [["laptop/grok", "install"]], true]);
  assert.deepEqual(JSON.parse(hub.of("agents").at(-1)!.body as string), { device: "laptop", kind: "grok", session: "ag_laptop_grok_x1" });
  hub.emit(reply("list", list()));
  assert.deepEqual(here(), ["laptop/grok", [["laptop/grok", "install"]], true]);
  hub.emit(reply("adding-session", JSON.stringify({ ok: true, ...JSON.parse(list()), adding: [{ key: "laptop/grok", kind: "grok", step: "login" }] })));
  assert.deepEqual(here(), ["laptop/grok", [["laptop/grok", "login"]], false]);
  agents.refreshList();
  hub.emit(reply("list", list({}, [agent(), agent({ key: "laptop/grok", exec: "grok" })])));
  assert.deepEqual(here(), ["laptop/grok", [], false]);
});

test("没加成（比如刚在别处登记了）：不再算在添加，原因记在 adding 上，登记表重读一次", async () => {
  const { hub, agents } = await setup();
  agents.refresh();
  hub.emit(reply("list", list()));
  agents.select("laptop/grok");
  agents.add("laptop/grok", "Grok", "ag_laptop_grok_x1");
  hub.emit(reply("adding-session", null, "cc-agents: grok 已经在 laptop 上了"));
  assert.deepEqual([agents.current, agents.adding, agents.saveState("adding").error, hub.of("agents").at(-1)!.op], ["auto", [], "cc-agents: grok 已经在 laptop 上了", "list"]);
});

test("记录页：从智能体页的“看历史记录”进去只看它的，从左栏进去看全部；对话里改好了一项，页面开着才重读，正在读的回来后再读一次", async () => {
  const { hub, agents } = await setup();
  agents.select("changes", "laptop/chatgpt");
  assert.deepEqual([agents.selected, agents.only], ["changes", "laptop/chatgpt"]);
  agents.select("log");
  assert.equal(agents.only, null);
  agents.tuned();
  assert.deepEqual(hub.of("agents"), [], "页面没开：打开时会读");
  agents.setOpen(true);
  agents.tuned();
  agents.tuned();
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "changes"]);
  hub.emit(reply("list", list()));
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "changes", "list"]);
});
