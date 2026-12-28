// store.ts 的特性测试：记下现在的行为（回执怎么处理、待定的模型和强度什么时候发出、额度新旧），重构时守住。
// 浏览器全局的桩和假 hub 在 fakeStore.ts，它必须排在 store.ts 前面导入。
import { event, fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { recallImage, rememberImage } from "../src/imageCache.ts";
import { ackReason, firstAsk, runningTasks, userState } from "../src/model.ts";
import { sidebarStatusSource } from "../src/sidebar.ts";
import { Store, type Session } from "../src/store.ts";
import type { Collab } from "../src/agents.ts";
import { NEW_DRAFT } from "../src/nav.ts";

const recording = (name: string) => readFileSync(new URL(`../../testdata/recordings/${name}/stream.jsonl`, import.meta.url), "utf8").trim().split("\n");
const INIT = recording("approval")[0];

beforeEach(() => {
  storage.clear();
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => mock.timers.reset());

/** 一个已知会话 s1；`init` 时先重放 system/init，让线程有 CLI 的会话 ID。 */
function setup(running = true, init = true) {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  // 现在的 hubd 在会话列表里说它支持分叉（侧边对话）。
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", running)], mem_available_mb: null, features: ["fork"] });
  if (init) hub.emit(event("s1", 0, INIT));
  const session = store.sessions.get("s1")!;
  return { store, hub, session };
}

// ---- 用户消息的回执 ----

test("用户消息回执成功：已送达；重复的回执没人等，忽略", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "你好");
  const [msg] = hub.users();
  assert.equal(msg.body.uuid, msg.id, "消息 uuid 就是输入 id");
  assert.equal(userState(session.thread, msg.id), "sending");
  hub.ack(msg);
  assert.equal(userState(session.thread, msg.id), "delivered");
  hub.ack(msg, "not_running");
  assert.equal(userState(session.thread, msg.id), "delivered");
  assert.equal(hub.of("start").length, 0);
});

test("用户消息回执进程不在：恢复进程，同一 id 只重发一次，再不在就标失败", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "你好");
  const [first] = hub.users();
  hub.ack(first, "not_running");
  const [start] = hub.of("start");
  assert.deepEqual(start, { type: "start", session: "s1", resume: session.thread.claudeSessionId, model: undefined });
  assert.ok(start.resume, "带上 CLI 的会话 ID");
  const users = hub.users();
  assert.equal(users.length, 2);
  assert.equal(users[1].id, first.id);
  assert.equal(users[1].line, first.line);
  assert.equal(userState(session.thread, first.id), "sending");
  hub.ack(users[1], "not_running");
  assert.equal(userState(session.thread, first.id), "failed");
  assert.equal(hub.of("start").length, 1, "不再重试");
  const item = session.thread.items.find((i) => i.kind === "user" && i.id === first.id);
  assert.equal(item?.kind === "user" && item.error, ackReason("not_running"));
});

/** CLI 回传用户消息：读到了这条，开始处理。 */
const echoLine = (uuid: string, content: string) => JSON.stringify({ type: "user", uuid, message: { role: "user", content } });

test("进程没了：写给它却没回传的消息标没送到、写上原因，可以重试", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "把登录页改一下");
  const [msg] = hub.users();
  hub.ack(msg);
  hub.emit({ type: "status", session: "s1", running: false });
  const item = session.thread.items.find((i) => i.kind === "user" && i.id === msg.id);
  assert.deepEqual(item?.kind === "user" && [item.state, item.error], ["failed", ackReason("not_running")]);
  store.retry(session, msg.id, "把登录页改一下");
  const again = hub.users()[1];
  assert.notEqual(again.id, msg.id, "重试用新的 id：旧的 hubd 记成写过了，会当重复的吞掉");
  assert.equal(hub.of("start").length, 1, "先恢复进程");
});

test("进程没了时还在发送中的消息不动：等它自己的回执，再恢复进程重发", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "你好");
  const [msg] = hub.users();
  hub.emit({ type: "status", session: "s1", running: false });
  assert.equal(userState(session.thread, msg.id), "sending");
  hub.ack(msg, "not_running");
  assert.equal(hub.of("start").length, 1);
  assert.equal(hub.users()[1].id, msg.id);
  // 迟到的“没在运行”说的是旧进程，不能把刚重发的标没送到。
  hub.emit({ type: "status", session: "s1", running: false });
  assert.equal(userState(session.thread, msg.id), "sending");
});

test("重连时进程已经没了：追上日志以后，还没回传的才标没送到", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "第一条");
  store.sendText(session, "第二条");
  const [read, unread] = hub.users();
  hub.ack(read);
  hub.ack(unread);
  hub.emit({ type: "attached", session: "s1", live: 1000 }, { type: "status", session: "s1", running: false });
  assert.equal(userState(session.thread, read.id), "delivered", "回传可能还在后面");
  hub.emit(event("s1", 100, echoLine(read.id, "第一条")), { type: "synced", session: "s1" });
  assert.equal(userState(session.thread, read.id), undefined);
  assert.equal(userState(session.thread, unread.id), "failed");
});

test("回放历史时发消息拉起了进程：追上日志时，写给新进程的消息不算没送到", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "attached", session: "s1", live: 1000 }, { type: "status", session: "s1", running: false });
  store.sendText(session, "接着做");
  const [msg] = hub.users();
  hub.ack(msg);
  hub.emit({ type: "synced", session: "s1" });
  assert.equal(userState(session.thread, msg.id), "delivered");
});

for (const error of ["stalled", "invalid"] as const) {
  test(`用户消息回执 ${error}：标失败，顶部提示原因`, () => {
    const { store, hub, session } = setup();
    store.sendText(session, "你好");
    const [msg] = hub.users();
    hub.ack(msg, error);
    assert.equal(userState(session.thread, msg.id), "failed");
    assert.equal(store.error, ackReason(error));
    assert.equal(session.thread.phase, "idle");
  });
}

test("用户消息没发到 hubd：标失败，不写原因，顶部显示连接层的错误", async () => {
  const { store, hub, session } = setup();
  hub.failSends(true);
  store.sendText(session, "你好");
  await settle();
  const item = session.thread.items.find((i) => i.kind === "user");
  assert.equal(item?.kind === "user" && item.state, "failed");
  assert.equal(item?.kind === "user" && item.error, undefined);
  assert.equal(store.error, "Error: 连接已断开");
});

test("启动失败的 error 事件已标失败：之后的进程不在回执不再重试", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "你好");
  const [msg] = hub.users();
  hub.emit({ type: "error", session: "s1", message: "启动失败" });
  assert.equal(userState(session.thread, msg.id), "failed");
  hub.ack(msg, "not_running");
  assert.equal(hub.of("start").length, 0);
  assert.equal(hub.users().length, 1);
});

test("进程已回收时发消息：先恢复进程再写", () => {
  const { store, hub, session } = setup(false);
  store.sendText(session, "你好");
  assert.equal(hub.of("start").length, 1);
  assert.equal(session.running, true);
  assert.equal(hub.controls("initialize").length, 1, "恢复后重新问模型和命令");
  assert.equal(hub.users().length, 1);
});

// ---- 模型和强度（含进程不在时的待定选择）----

test("切换模型被拒：退回原来的模型并提示；进程不在：记成待定", () => {
  const { store, hub, session } = setup();
  session.thread.model = "sonnet";
  store.setModel(session, "opus");
  assert.equal(session.thread.model, "opus");
  hub.ack(hub.controls("set_model")[0], "invalid");
  assert.equal(session.thread.model, "sonnet");
  assert.equal(store.error, `切换模型失败：${ackReason("invalid")}`);

  store.setModel(session, "haiku");
  hub.ack(hub.controls("set_model")[1], "not_running");
  assert.equal(session.thread.model, "haiku");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.pending")!), { s1: { model: "haiku" } });
});

test("一轮进行中切换模型：记成下一轮的模型", () => {
  const { store, session } = setup();
  store.sendText(session, "你好");
  store.setModel(session, "opus");
  assert.equal(session.thread.nextModel, "opus");
});

test("进程不在时选的模型和强度：存本地，刷新后照样显示，恢复进程时带上并清掉", () => {
  const first = setup(false);
  first.store.setModel(first.session, "opus");
  first.store.setEffort(first.session, "high");
  assert.equal(first.hub.inputs().length, 0, "进程不在，不写 FIFO");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.pending")!), { s1: { model: "opus", effort: "high" } });

  // 刷新：新的 Store 从本地读出待定选择，重放日志后套上。
  const { store, hub, session } = setup(false);
  assert.equal(session.thread.model, "opus");
  assert.equal(session.thread.effort, "high");

  store.sendText(session, "你好");
  const [start] = hub.of("start");
  assert.equal(start.model, "opus");
  assert.equal(hub.controls("apply_flag_settings")[0].body.request.settings.effortLevel, "high");
  assert.equal(hub.controls("set_model").length, 0, "模型走 --model，不再发 set_model");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.pending")!), {});
  hub.emit({ type: "status", session: "s1", running: true });
  assert.equal(hub.controls("set_model").length, 0, "用掉的待定选择不再补发");
  assert.equal(hub.controls("apply_flag_settings").length, 1);
});

test("别的设备先拉起了进程：补发本机待定的模型和强度", () => {
  const { store, hub, session } = setup(false);
  store.setModel(session, "opus");
  store.setEffort(session, undefined);
  hub.emit({ type: "status", session: "s1", running: true });
  assert.equal(hub.controls("set_model")[0].body.request.model, "opus");
  assert.equal(hub.controls("apply_flag_settings")[0].body.request.settings.effortLevel, null, "恢复默认也要补发");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.pending")!), {});
});

test("列表里看到会话在运行：同样补发待定选择", () => {
  const first = setup(false);
  first.store.setModel(first.session, "opus");
  const hub = fakeHub();
  new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null });
  assert.equal(hub.controls("set_model")[0].body.request.model, "opus");
});

test("恢复进程时重发当前强度：强度只在进程里有效", () => {
  const { store, hub, session } = setup();
  session.thread.effort = "low";
  store.sendText(session, "你好");
  hub.ack(hub.users()[0], "not_running");
  assert.equal(hub.controls("apply_flag_settings")[0].body.request.settings.effortLevel, "low");
});

test("设置强度回执进程不在：记成待定；被拒：提示", () => {
  const { store, hub, session } = setup();
  store.setEffort(session, "max");
  hub.ack(hub.controls("apply_flag_settings")[0], "not_running");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.pending")!), { s1: { effort: "max" } });
  store.setEffort(session, "low");
  hub.ack(hub.controls("apply_flag_settings")[1], "stalled");
  assert.equal(store.error, `设置推理强度失败：${ackReason("stalled")}`);
  assert.equal(session.thread.effort, "low", "强度不回滚");
});

// ---- 卡片回复（用真实录制的审批请求）----

function approval() {
  const ctx = setup(true, false);
  recording("approval")
    .slice(0, 18)
    .forEach((line, i) => ctx.hub.emit(event("s1", i * 1000, line)));
  const ask = firstAsk(ctx.session.thread);
  assert.ok(ask, "录制里有审批请求");
  return { ...ctx, ask };
}

test("回复卡片：发出后锁住；回执进程不在：卡片失效", () => {
  const { store, hub, session, ask } = approval();
  store.allow(session, ask);
  const [reply] = hub.replies();
  assert.equal(reply.body.response.request_id, ask.requestId);
  assert.equal(ask.sent, true);
  hub.ack(reply, "not_running");
  assert.equal(ask.expired, true);
});

test("回复卡片被拒：解锁并写上原因，输入框里打的话放回草稿", () => {
  const { store, hub, session, ask } = approval();
  store.deny(session, ask, "用户没有选选项，而是回复：换个目录", "换个目录");
  assert.equal(ask.reply, "换个目录");
  hub.ack(hub.replies()[0], "stalled");
  assert.equal(ask.sent, false);
  assert.equal(ask.reply, undefined);
  assert.equal(ask.error, ackReason("stalled"));
  assert.equal(store.draft("s1"), "换个目录");
});

test("回复卡片没发到 hubd：提示可以再试", async () => {
  const { store, hub, session, ask } = approval();
  hub.failSends(true);
  store.allow(session, ask);
  await settle();
  assert.equal(ask.sent, false);
  assert.equal(ask.error, "没有发出，可以再试一次");
});

// ---- 一轮进行中再发的消息 ----

test("插入的消息写进去了：标已送达；没写进去：转成等结束并提示", () => {
  const { store, hub, session } = setup();
  store.sendText(session, "先做这个");
  store.enqueue(session, "顺便看看那个", "insert");
  store.enqueue(session, "还有这个", "insert");
  const [, a, b] = hub.users();
  hub.ack(a);
  hub.ack(b, "stalled");
  assert.deepEqual(
    session.queue.map((q) => [q.text, q.mode, q.delivered ?? false]),
    [
      ["顺便看看那个", "insert", true],
      ["还有这个", "wait", false],
    ],
  );
  assert.equal(store.error, ackReason("stalled"));
});

test("进程结束：没发出的排队消息放回输入框", () => {
  const { store, hub, session } = setup();
  store.setDraft("s1", "草稿");
  store.sendText(session, "先做这个");
  store.enqueue(session, "等结束再说", "wait");
  hub.emit({ type: "status", session: "s1", running: false });
  assert.deepEqual(session.queue, []);
  assert.equal(store.draft("s1"), "草稿\n\n等结束再说");
});

// ---- 额度 ----

const limitLine = (utilization: number) =>
  JSON.stringify({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization, resetsAt: 2000000000 } } } });

test("打开会话时重放的历史额度不盖掉实时额度；之后的实时事件照常更新", () => {
  const { store, hub } = setup(true, false);
  hub.emit(event("s1", 5000, limitLine(0.5)));
  hub.emit({ type: "sessions", sessions: [sessionInfo("s2", true, { updated: 50 })], mem_available_mb: null });
  hub.emit({ type: "attached", session: "s2", live: 1000 });
  hub.emit(event("s2", 100, limitLine(0.9)));
  assert.equal(store.limits.fiveHour?.utilization, 0.5, "s2 的历史不算");
  hub.emit(event("s2", 1200, limitLine(0.6)));
  assert.equal(store.limits.fiveHour?.utilization, 0.6, "s2 的实时事件算");
  assert.equal(storage.getItem("cchub.limits"), null, "合并到 1 秒后写一次");
  mock.timers.tick(1000);
  assert.equal(JSON.parse(storage.getItem("cchub.limits")!).fiveHour.utilization, 0.6);
});

// ---- 新会话 ----

test("会话栏、最近和归档筛掉侧边对话；窗格默认是本主对话最近说过话、没关掉的那个", () => {
  const { store, hub } = setup();
  const sessions = [
    sessionInfo("s2", false, { archived: true }),
    sessionInfo("new", false, { parent: "s1", active: 200 }),
    sessionInfo("old", true, { parent: "s1", active: 100 }),
    sessionInfo("closed", false, { parent: "s1", active: 300, archived: true }),
    sessionInfo("other", false, { parent: "s2", active: 400 }),
  ];
  hub.emit({ type: "sessions", sessions });
  assert.deepEqual(store.mainSessions().map((s) => s.id), ["s1"]);
  assert.deepEqual(store.archivedSessions().map((s) => s.id), ["s2"]);
  assert.equal(store.sideSession("s1")?.id, "new");
  assert.equal(store.sideSession("s2")?.id, "other");
  assert.equal(store.sideSession("missing"), undefined);
  hub.emit({ type: "sessions", sessions: [sessionInfo("old", true, { parent: "s1", active: 500 })] });
  assert.equal(store.sideSession("s1")?.id, "old", "接着聊了旧的，下次打开就是它");
});

test("侧边对话的历史：都列着（关掉过的也在），选哪个就一直是哪个；新开一个不关旧的", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "sessions", sessions: [
    sessionInfo("a", true, { parent: "s1", active: 300 }), sessionInfo("b", false, { parent: "s1", active: 200 }),
    sessionInfo("closed", false, { parent: "s1", active: 400, archived: true }), sessionInfo("other", false, { parent: "s2", active: 900 }),
  ] });
  assert.deepEqual(store.sides("s1").map((s) => s.id), ["closed", "a", "b"], "最近说过话的在前，别的主对话的不算");
  assert.equal(store.sideSession("s1")?.id, "a");

  store.pickSide(session, "b");
  hub.emit({ type: "sessions", sessions: [sessionInfo("a", true, { parent: "s1", active: 999 })], features: ["fork"] });
  assert.equal(store.sideSession("s1")?.id, "b", "选过了，别的那个又说了话也不会自己换过去");
  assert.equal(hub.of("archive").length, 0);

  store.pickSide(session, "closed");
  assert.deepEqual(hub.of("archive"), [{ type: "archive", session: "closed", archived: false }], "以前关掉的先恢复，才接得上");
  assert.equal(store.sideSession("s1")?.id, "closed");

  store.pickSide(session, null);
  assert.equal(store.sideSession("s1"), undefined, "新开一个：先是空白的");
  store.forkSession(session, "再问一件别的");
  const fresh = store.sideSession("s1")!;
  assert.equal(hub.of("start").at(-1).session, fresh.id, "发出第一句才真的开");
  assert.ok(!["a", "b", "closed"].includes(fresh.id));
  assert.equal(hub.of("archive").length, 1, "旧的没被关掉");
  assert.deepEqual(store.sides("s1").map((s) => s.archived), [false, false, false, false]);
  assert.equal(store.sideSession("s2")?.id, "other", "各个主对话各选各的");
});

test("正看着的侧边对话不会自己换掉：别的设备上又开了一个，这边还是原来的", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("a", false, { parent: "s1", active: 300 })] });
  store.viewSide(store.sideSession("s1")!);
  assert.equal(hub.of("attach").at(-1).session, "a");
  hub.emit({ type: "sessions", sessions: [sessionInfo("b", true, { parent: "s1", active: 800 })] });
  assert.equal(store.sideSession("s1")?.id, "a");
  // 窗格画完才来认准，这时已经点了新开或换成别的：不切回去。
  const [b, a] = store.sides("s1");
  store.pickSide(store.sessions.get("s1")!, null);
  store.viewSide(a);
  assert.equal(store.sideSession("s1"), undefined);
  store.pickSide(store.sessions.get("s1")!, b.id);
  store.viewSide(a);
  assert.equal(store.sideSession("s1")?.id, "b");
});

test("侧边等待审批时在主会话行加前缀，主会话自己的审批优先", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("side", true, { parent: "s1" })] });
  const side = store.sideSession("s1")!;
  const request = recording("approval").find((line) => JSON.parse(line).request?.subtype === "can_use_tool")!;
  hub.emit(event(side.id, 1, request));
  const source = sidebarStatusSource(session, [side]);
  assert.equal(source.prefix, "侧边：");
  assert.equal(firstAsk(source.session.thread)?.kind, "approval");
  hub.emit(event(session.id, 1, request));
  assert.deepEqual(sidebarStatusSource(session, [side]), { session, prefix: "" });
});

test("有几个侧边对话时，不是正看着的那个在等你，侧栏照样亮，点进去就是它", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("new", false, { parent: "s1", active: 500 }), sessionInfo("old", true, { parent: "s1", active: 200 })] });
  store.select("s1");
  assert.equal(store.sideSession("s1")?.id, "new");
  hub.emit(event("old", 1, recording("approval").find((line) => JSON.parse(line).request?.subtype === "can_use_tool")!));
  const source = sidebarStatusSource(session, store.sides("s1"));
  assert.deepEqual([source.session.id, source.prefix], ["old", "侧边："]);
  store.select(source.session.id);
  assert.deepEqual([store.selected, store.pane, store.sideSession("s1")?.id], ["s1", "side", "old"]);
});

// ---- 12-17 侧栏“等你”也认服务器上的智能体等你批准的请示（用户：要和 Claude 的一样，侧栏写着要你干什么） ----

const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const agentRequest = (session: string, extra: object = {}) => ({
  id: `a-20261217-062639-${session.padEnd(6, "0").slice(0, 6)}`, created: new Date().toISOString(), expires: later(600_000),
  status: "pending", agent: "server/antigravity", run: "20261217-062541-6d8064", session, project: "", where: "device",
  what: "node D:\\outside\\hello.js", why: "脚本内容读不到", category: "", ...extra,
});
const approvalsEvent = (...recs: object[]) => ({ type: "agents", op: "approvals", json: JSON.stringify({ version: 1, approvals: recs }), error: null });
const REQUEST_HINT = "等你批准：Antigravity 要在电脑上执行 node D:\\outside\\hello.js";

test("服务器上的智能体等你批准：侧栏这一行算等你，提示写谁要做什么；定了、过期了、别的对话的不算", () => {
  const { store, hub, session } = setup();
  assert.equal(store.waits(session), false);
  hub.emit(approvalsEvent(agentRequest("s1")));   // 客户端后台读回来的也走这里
  assert.equal(store.waits(session), true);
  assert.equal(store.waitHint(session), REQUEST_HINT);
  hub.emit(approvalsEvent(agentRequest("s1", { status: "allowed" })));
  assert.equal(store.waits(session), false, "你点过了");
  hub.emit(approvalsEvent(agentRequest("s1", { expires: later(-1000) })));
  assert.equal(store.waits(session), false, "10 分钟没人点，已按拒绝处理");
  hub.emit(approvalsEvent(agentRequest("s2")));
  assert.equal(store.waits(session), false, "别的对话的请示");
});

test("请示和 Claude 的卡片、提醒一起：Claude 自己的卡片先说；侧边对话里的请示由主对话这一行替它提示", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("side", true, { parent: "s1" })] });
  const side = store.sideSession("s1")!;
  hub.emit(approvalsEvent(agentRequest("side")));
  const waits = (s: Session) => store.waits(s);
  const source = sidebarStatusSource(session, [side], waits);
  assert.deepEqual(source, { session: side, prefix: "侧边：" });
  assert.equal(store.waitHint(source.session), REQUEST_HINT);
  const ask = recording("approval").find((line) => JSON.parse(line).request?.subtype === "can_use_tool")!;
  hub.emit(event(session.id, 1, ask));
  hub.emit(approvalsEvent(agentRequest("s1"), agentRequest("side")));
  assert.deepEqual(sidebarStatusSource(session, [side], waits), { session, prefix: "" }, "主对话自己在等你");
  assert.notEqual(store.waitHint(session), REQUEST_HINT, "Claude 自己的卡片先说");
  assert.ok(store.waitHint(session));
});

test("侧边首发继承目录、模型和强度；拿到自己的 Claude ID 之前重试分叉，之后普通续聊", () => {
  const { store, hub, session } = setup(true, false);
  store.select(session.id);
  store.forkSession(session, "还不能分叉");
  assert.equal(hub.of("start").length, 0);
  hub.emit(event(session.id, 0, INIT));
  session.thread.model = "sonnet";
  session.thread.effort = "high";
  store.forkSession(session, "侧边问题");
  const side = store.sideSession(session.id)!;
  assert.notEqual(side.id, session.id);
  assert.equal(store.selected, session.id);
  const fork = { type: "start", session: side.id, cwd: "/work", parent: session.id, fork: true, resume: session.thread.claudeSessionId, model: "sonnet" };
  assert.deepEqual(hub.of("start"), [{ ...fork, title: "侧边问题", prompt: "侧边问题" }]);
  assert.equal(hub.users()[0].session, side.id);
  assert.equal(hub.controls("apply_flag_settings")[0].body.request.settings.effortLevel, "high");
  hub.ack(hub.users()[0], "not_running");
  assert.deepEqual(hub.of("start")[1], fork);
  hub.emit({ type: "status", session: side.id, running: false });
  store.sendText(side, "再问一次");
  assert.deepEqual(hub.of("start")[2], fork);
  hub.emit(event(side.id, 1, JSON.stringify({ type: "system", subtype: "init", session_id: "own-claude" })));
  hub.emit({ type: "status", session: side.id, running: false });
  store.sendText(side, "接着聊");
  assert.deepEqual(hub.of("start")[3], { type: "start", session: side.id, resume: "own-claude", model: undefined });
});

test("hubd 没说支持分叉（旧版会把侧边对话写进主对话的记录）：不发分叉，提示升级", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null });
  hub.emit(event("s1", 0, INIT));
  const session = store.sessions.get("s1")!;
  store.forkSession(session, "侧边问题");
  assert.equal(hub.of("start").length, 0);
  assert.equal(store.sideSession("s1"), undefined);
  assert.match(store.error ?? "", /hubd 版本较旧/);
  // 还没拿到自己 Claude ID 的侧边对话，恢复时也要分叉：一样不发。
  hub.emit({ type: "sessions", sessions: [sessionInfo("side", false, { parent: "s1" })] });
  const side = store.sessions.get("side")!;
  store.sendText(side, "接着问");
  assert.equal(hub.of("start").length, 0);
  assert.equal(store.draft("side"), "接着问", "没发出去的话放回输入框");
  store.setDraft("side", "");
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, features: ["fork"] });
  store.forkSession(session, "现在可以了");
  assert.equal(hub.of("start").length, 1);
  assert.equal(hub.of("start")[0].fork, true);
});

test("主对话被清理（不在列表里）：侧边对话当普通会话显示，打开的就是它自己", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("lost", false, { parent: "gone" }), sessionInfo("kept", false, { parent: "s1" })] });
  assert.deepEqual(store.mainSessions().map((s) => s.id).sort(), ["lost", "s1"]);
  store.select("lost");
  assert.equal(store.selected, "lost");
  assert.notEqual(store.pane, "side");
  store.select("kept");
  assert.equal(store.selected, "s1", "主对话还在的侧边对话照旧打开主对话和侧边窗格");
  assert.equal(store.pane, "side");
});

test("归档主会话同时关闭其所有未归档侧边，恢复时只恢复主会话", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "sessions", sessions: [
    sessionInfo("a", true, { parent: session.id }), sessionInfo("b", false, { parent: session.id }),
    sessionInfo("c", false, { parent: session.id, archived: true }), sessionInfo("d", true, { parent: "other" }),
  ] });
  store.archive(session);
  assert.deepEqual(hub.of("archive").map((m) => [m.session, m.archived]), [["s1", true], ["a", true], ["b", true]]);
  assert.equal(store.sessions.get("a")!.running, false);
  assert.equal(store.sideSession("s1"), undefined);
  assert.equal(store.sideSession("other")?.id, "d");
  store.unarchive(session);
  assert.deepEqual(hub.of("archive").slice(3), [{ type: "archive", session: "s1", archived: false }]);
  assert.equal(store.sideSession("s1"), undefined);
  assert.equal(store.sides("s1").length, 3, "侧边对话在历史里还找得到");
});

test("新会话：启动、订阅、问模型、设强度、发第一条消息，几秒后刷新列表拿标题", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  store.newSession("修一下登录\n细节如下", "/work", "default", "high");
  const [start] = hub.of("start");
  assert.equal(start.cwd, "/work");
  assert.equal(start.title, "修一下登录");
  assert.equal(start.prompt, "修一下登录\n细节如下");
  assert.equal(start.model, undefined, "选“默认”不带 --model");
  assert.equal(hub.of("attach")[0].session, start.session);
  assert.equal(hub.controls("initialize").length, 1);
  assert.equal(hub.controls("apply_flag_settings")[0].body.request.settings.effortLevel, "high");
  assert.equal(hub.users()[0].body.message.content, "修一下登录\n细节如下");
  assert.equal(store.selected, start.session);
  const lists = () => hub.of("list").length;
  const before = lists();
  mock.timers.tick(7000);
  assert.equal(lists(), before + 1);
  mock.timers.tick(13000);
  assert.equal(lists(), before + 2);
});

test("上下文上限：按模型记在本地，新会话第一轮结束前上下文环就有进度，刷新后也在", () => {
  // 上限只在一轮结束的 `result` 里（`modelUsage[模型].contextWindow`），录制里是 1000000。
  const lines = recording("approval");
  const result = lines.findIndex((line) => JSON.parse(line).type === "result");
  const { store, hub } = setup(true, false);
  lines.forEach((line, i) => hub.emit(event("s1", i * 1000, line)));
  assert.deepEqual(JSON.parse(storage.getItem("cchub.contextWindows")!), { "claude-haiku-5-5": 1000000 }, "按模型 ID 记");
  const firstTurn = (s: Store, h: ReturnType<typeof fakeHub>) => {
    h.emit({ type: "sessions", sessions: [sessionInfo("s2", true)], mem_available_mb: null });
    lines.slice(0, result).forEach((line, i) => h.emit(event("s2", i * 1000, line)));
    const context = s.sessions.get("s2")!.thread.context;
    assert.ok(context?.used, "第一轮结束前已经有用量");
    return context.max;
  };
  assert.equal(firstTurn(store, hub), 1000000, "同一个窗口里开的新会话");
  const again = fakeHub();
  assert.equal(firstTurn(new Store(again.hub), again), 1000000, "刷新后（新的 Store）从本地读出");
});

// ---- 本地存储：键名和格式是老用户数据的约定，不能变 ----

test("偏好存在本地，新开窗口照样读到", async () => {
  const { store } = setup();
  await store.connect("ws://hub");
  store.chooseWorkspace("/work/app");
  store.clickView("plugins", false);
  store.clickView("plugins", false);
  store.toggleVerbose();
  store.setDefaults({ model: "opus", effort: "high" });
  store.setDraft("s1", "没写完的话");
  store.setDraft("s2", "");
  assert.equal(storage.getItem("cchub.url"), "ws://hub");
  assert.equal(storage.getItem("cchub.cwd"), "/work/app");
  assert.equal(storage.getItem("cchub.view"), "plugins");
  assert.equal(storage.getItem("cchub.sideCollapsed"), "1");
  assert.equal(storage.getItem("cchub.verbose"), "1");
  assert.equal(storage.getItem("cchub.defaults"), '{"model":"opus","effort":"high"}');
  assert.equal(storage.getItem("cchub.drafts"), '{"s1":"没写完的话"}');

  const again = new Store(fakeHub().hub);
  assert.equal(again.url, "ws://hub");
  assert.equal(again.showSettings, false);
  assert.equal(again.cwd, "/work/app");
  assert.equal(again.view, "plugins");
  assert.equal(again.sideCollapsed, true);
  assert.equal(again.verbose, true);
  assert.deepEqual(again.defaults, { model: "opus", effort: "high" });
  assert.equal(again.draft("s1"), "没写完的话");
});

test("第一次打开：没有地址先弹设置，视图是首页，其余都是默认", () => {
  const store = new Store(fakeHub().hub);
  assert.equal(store.url, "");
  assert.equal(store.showSettings, true);
  assert.equal(store.view, "home");
  assert.equal(store.sideCollapsed, false);
  assert.equal(store.verbose, false);
  assert.equal(store.cwd, "");
  assert.deepEqual(store.defaults, {});
  assert.deepEqual(store.commands, []);
  assert.equal(store.pane, null);
});

test("会话里点开模型菜单：这个会话的进程问过也再问一次，拿最新的模型列表", () => {
  const { store, hub, session } = setup();
  assert.equal(hub.controls("initialize").length, 1, "窗口打开时问过一次");
  store.refreshModels(session);
  assert.equal(hub.controls("initialize").length, 2);
});

test("新会话页点开模型菜单：问一个运行中的进程；一个都没在运行就不问，用本地那份", () => {
  const { store, hub } = setup();
  store.refreshModels();
  assert.equal(hub.controls("initialize").length, 2);
  const idle = setup(false);
  idle.store.refreshModels();
  assert.equal(idle.hub.controls("initialize").length, 0);
});

test("initialize 回复里的模型和命令存本地，新开窗口先用它们；读不出时用内置的几个别名", () => {
  storage.setItem("cchub.models", "{坏的");
  const { store, hub, session } = setup();
  assert.deepEqual(
    store.models.map((m) => m.value),
    ["default", "opus", "sonnet", "haiku"],
  );
  const [init] = hub.controls("initialize");
  const models = [{ value: "opus", displayName: "Opus 5.5" }];
  const commands = [{ name: "review", description: "审查" }];
  const reply = { type: "control_response", response: { subtype: "success", request_id: init.body.request_id, response: { models, commands } } };
  hub.emit(event("s1", 2000, JSON.stringify(reply)));
  assert.deepEqual(store.models, models);
  assert.deepEqual(session.commands, commands);
  assert.equal(storage.getItem("cchub.models"), JSON.stringify(models));
  assert.equal(storage.getItem("cchub.commands"), JSON.stringify(commands));

  const again = new Store(fakeHub().hub);
  assert.deepEqual(again.models, models);
  assert.deepEqual(
    again.commandsFor().map((c) => c.name),
    ["resume", "review"],
  );
});

test("缓存的额度去掉来源再用：上次的“运行中”等级不能压住这次的数据", () => {
  storage.setItem("cchub.limits", JSON.stringify({ fiveHour: { utilization: 0.4, resetsAt: 2000000000, source: { session: "x", seq: 1, rank: 9e15 } } }));
  const store = new Store(fakeHub().hub);
  assert.deepEqual(store.limits.fiveHour, { utilization: 0.4, resetsAt: 2000000000 });
});

const taskStarted = (id: string) => JSON.stringify({ type: "system", subtype: "task_started", task_id: id, description: "跑测试", task_type: "local_bash" });

test("后台任务第一次出现时记下开始时间，窗口重建后重放还能用；只留最近 200 条", () => {
  const old = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`old${i}`, i + 1]));
  storage.setItem("cchub.taskTimes", JSON.stringify(old));
  const a = setup();
  a.hub.emit(event("s1", 100, taskStarted("t1")));
  const at = a.session.thread.tasks.get("t1")!.startedAt!;
  assert.ok(at > 0);
  const saved = JSON.parse(storage.getItem("cchub.taskTimes")!);
  assert.equal(Object.keys(saved).length, 200);
  assert.equal(saved.t1, at);
  assert.equal(saved.old0, undefined, "最早的被挤掉");

  const b = setup();
  b.hub.emit(event("s1", 100, taskStarted("t1")));
  assert.equal(b.session.thread.tasks.get("t1")!.startedAt, at);
});

test("重放时第一次看到的就是已结束的任务：开始时间未知，不记", () => {
  const { hub, session } = setup();
  hub.emit(event("s1", 100, JSON.stringify({ type: "system", subtype: "task_notification", task_id: "t9", status: "completed", summary: "完成" })));
  assert.equal(session.thread.tasks.get("t9")!.startedAt, undefined);
  assert.equal(storage.getItem("cchub.taskTimes"), null);
});

// ---- 窗格和后退 / 前进 ----

test("右侧窗格每个会话各记各的：没开过的不出现，切回来还在；新会话页单独算", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("s2", true)] });
  store.select("s1");
  store.openPane("side");
  store.select("s2");
  assert.equal(store.pane, null, "s2 没开过");
  store.togglePane("tasks");
  store.select("s1");
  assert.equal(store.pane, "side");
  store.select(null);
  assert.equal(store.pane, null, "新会话页也没开过");
  store.openPane("usage");
  store.select("s2");
  assert.equal(store.pane, "tasks");
  store.togglePane("tasks");
  assert.equal(store.pane, null, "同一个再点一次关上");
  store.select("s1");
  assert.equal(store.pane, "side", "关的是 s2 的，s1 的还开着");
});

test("窗格记在本地，重开软件还在；不认识的不用，会话没了的清掉；旧版所有会话共用的那一份不再读", () => {
  storage.setItem("cchub.pane", "side");
  storage.setItem("cchub.panes", JSON.stringify({ s1: "tasks", s2: "todos", gone: "info", "": 3 }));
  const { store, hub } = setup();
  assert.equal(store.pane, null, "新会话页");
  store.select("s1");
  assert.equal(store.pane, "tasks");
  hub.emit({ type: "sessions", sessions: [sessionInfo("s2", false)] });
  store.select("s2");
  assert.equal(store.pane, null, "待办窗格已经没有了");
  store.openPane("images");
  assert.deepEqual(JSON.parse(storage.getItem("cchub.panes")!), { s1: "tasks", s2: "images" });
  store.closePane();
  store.select("s1");
  store.closePane();
  assert.equal(storage.getItem("cchub.panes"), "{}");
});

test("窗格打开的动画只在你点开时播，切会话不播", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("s2", true)] });
  store.select("s1");
  store.openPane("tasks");
  assert.equal(store.paneFresh, true);
  store.select("s2");
  store.select("s1");
  assert.equal(store.pane, "tasks");
  assert.equal(store.paneFresh, false);
});

test("手机上切到一个会话先看对话：上次开着的窗格不盖在上面；点侧边对话的通知照样直接打开它", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("s2", true), sessionInfo("side", true, { parent: "s1" })] });
  const wide = globalThis.matchMedia;
  Object.defineProperty(globalThis, "matchMedia", { value: () => ({ matches: true }), configurable: true, writable: true });
  try {
    store.select("s1");
    store.openPane("tasks");
    store.select("s2");
    store.select("s1");
    assert.equal(store.pane, null);
    store.select("side");
    assert.deepEqual([store.selected, store.pane], ["s1", "side"]);
  } finally {
    Object.defineProperty(globalThis, "matchMedia", { value: wide, configurable: true, writable: true });
  }
});

test("后退 / 前进：在看过的会话之间来回，跳过已关闭的；走到新位置就丢掉前进那一截", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: ["a", "b", "c"].map((id) => sessionInfo(id, false)), mem_available_mb: null });
  for (const id of ["a", "b", "b", "c"]) store.select(id);
  const back = () => (store.go(-1), store.selected);
  assert.equal(back(), "b", "连续重复的只记一次");
  assert.equal(back(), "a");
  assert.equal(back(), null, "最早是新会话页");
  assert.equal(store.canGo(-1), false);
  store.go(1);
  assert.equal(store.selected, "a");
  store.select("c");
  assert.equal(store.canGo(1), false);
  store.select("b");
  store.archive(store.sessions.get("c")!);
  assert.equal(back(), "a", "已关闭的跳过");
});

test("后退历史最多记 50 个位置", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  const ids = Array.from({ length: 60 }, (_, i) => `s${i}`);
  hub.emit({ type: "sessions", sessions: ids.map((id) => sessionInfo(id, false)), mem_available_mb: null });
  for (const id of ids) store.select(id);
  let steps = 0;
  while (store.canGo(-1)) {
    store.go(-1);
    steps++;
  }
  assert.equal(steps, 49);
  assert.equal(store.selected, "s10");
});

// ---- 拖入文件和选工作区的挂载 ----

const PROJECT = "/mnt/laptop/d/proj";

test("拖入文件：项目内的换成相对路径；项目外的先挂载所在目录（同一目录只挂一次），挂上后换成服务器路径", () => {
  const { store, hub } = setup();
  store.dropFiles("s1", ["D:\\proj\\src\\a.ts", "D:\\notes\\x.md", "D:\\notes\\y.md", "D:\\other\\z.txt", "D:\\root.txt"], PROJECT);
  assert.deepEqual(hub.of("mount"), [
    { type: "mount", device: "laptop", path: "D:\\notes" },
    { type: "mount", device: "laptop", path: "D:\\other" },
  ]);
  assert.deepEqual(store.files("s1"), [
    { path: "src/a.ts", reachable: true },
    { path: "D:\\notes\\x.md", reachable: false, pending: true },
    { path: "D:\\notes\\y.md", reachable: false, pending: true },
    { path: "D:\\other\\z.txt", reachable: false, pending: true },
    { path: "D:\\root.txt", reachable: false },
  ]);
  store.dropFiles("s1", ["D:\\proj\\src\\a.ts"], PROJECT);
  assert.equal(store.files("s1").length, 5, "同一个文件不重复加");

  hub.emit({ type: "mounted", device: "laptop", path: "D:\\notes", cwd: "/mnt/laptop/d/notes/", error: null });
  hub.emit({ type: "mounted", device: "laptop", path: "D:\\other", cwd: null, error: "设备离线" });
  assert.deepEqual(store.files("s1"), [
    { path: "src/a.ts", reachable: true },
    { path: "/mnt/laptop/d/notes/x.md", reachable: true },
    { path: "/mnt/laptop/d/notes/y.md", reachable: true },
    { path: "D:\\other\\z.txt", reachable: false, error: "设备离线" },
    { path: "D:\\root.txt", reachable: false },
  ]);
  assert.equal(store.cwd, "", "为文件挂的目录不切换工作区");
  assert.equal(store.takeFiles("s1").length, 5);
  assert.deepEqual(store.files("s1"), []);
});

test("两个输入框拖入同一目录的文件：只挂一次，结果各自套上", () => {
  const { store, hub } = setup();
  store.dropFiles("s1", ["D:\\notes\\x.md"], PROJECT);
  store.dropFiles("", ["D:\\notes\\y.md"], PROJECT);
  assert.equal(hub.of("mount").length, 1);
  hub.emit({ type: "mounted", device: "laptop", path: "D:\\notes", cwd: "/mnt/laptop/d/notes", error: null });
  assert.deepEqual(store.files("s1"), [{ path: "/mnt/laptop/d/notes/x.md", reachable: true }]);
  assert.deepEqual(store.files(""), [{ path: "/mnt/laptop/d/notes/y.md", reachable: true }]);
});

test("选工作区时挂载设备目录：挂上就选中并记住，失败显示原因", () => {
  const { store, hub } = setup();
  store.openWorkspace();
  store.mount("laptop", "D:\\proj");
  assert.equal(store.mounting, true);
  hub.emit({ type: "mounted", device: "laptop", path: "D:\\proj", cwd: PROJECT, error: null });
  assert.equal(store.mounting, false);
  assert.equal(store.cwd, PROJECT);
  assert.equal(store.showWorkspace, false);
  assert.equal(storage.getItem("cchub.cwd"), PROJECT);
  store.mount("laptop", "D:\\gone");
  hub.emit({ type: "mounted", device: "laptop", path: "D:\\gone", cwd: null, error: null });
  assert.equal(store.mountError, "挂载失败");
  assert.equal(store.cwd, PROJECT);
});

// ---- 服务器负载 ----

test("服务器负载：平时不轮询，连上和刷新会话列表（回到窗口时）顺带问一次", async () => {
  const { store, hub } = setup();
  store.refresh();
  assert.equal(hub.of("host_load").length, 0, "没连上不问");
  await store.connect("ws://hub");
  assert.equal(hub.of("host_load").length, 1, "连上时和会话列表一起问");
  store.refresh();
  assert.equal(hub.of("host_load").length, 2, "刷新会话列表时也问");
});

test("服务器负载：旧 hubd 不认识这个请求时不报错、不再问，重连后再试一次", async () => {
  const { store, hub } = setup();
  await store.connect("ws://hub");
  assert.equal(hub.of("host_load").length, 1);
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `host_load`, expected one of `start`" });
  assert.equal(store.error, null);
  assert.equal(store.hostLoad.unsupported, true);
  store.requestHostLoad();
  store.refresh();
  assert.equal(hub.of("host_load").length, 1, "不再问");
  await store.connect("ws://hub");
  assert.equal(hub.of("host_load").length, 2, "重连的可能是升级过的 hubd");
});

test("服务器负载：收到统计记下结果和走势；失败时保留上一次的结果，不弹顶部错误", () => {
  const { store, hub } = setup();
  const load = { cpus: 2, cpu_permille: 500, load_x100: [100, 90, 80], mem_total_mb: 2000, mem_available_mb: 1000, sessions: [{ session: "s1", cpu_permille: 300, mem_mb: 250 }], others: [] };
  hub.emit({ type: "host_load", load, error: null });
  assert.deepEqual(store.hostLoad.load, load);
  assert.equal(store.hostLoad.history.length, 1);
  hub.emit({ type: "host_load", load: null, error: "读不了 /proc/stat" });
  assert.deepEqual(store.hostLoad.load, load);
  assert.equal(store.hostLoad.error, "读不了 /proc/stat");
  assert.equal(store.error, null);
});

// ---- 同步中（先显示本机缓存或回放历史，追上服务器之前）----

/** 把审批录制重放到第一个审批请求，返回那张卡片。 */
function replayToApproval(hub: ReturnType<typeof fakeHub>, session: Session) {
  const lines = recording("approval");
  const ask = lines.findIndex((line) => line.includes('"can_use_tool"'));
  lines.slice(1, ask + 1).forEach((line, i) => hub.emit(event("s1", i + 1, line)));
  const card = firstAsk(session.thread);
  assert.ok(card, "录制里有审批卡片");
  return card;
}

test("同步中：订阅回了 attached 进入，追上（synced）后退出", () => {
  const { hub, session } = setup();
  assert.equal(session.syncing, false);
  hub.emit({ type: "attached", session: "s1", live: 100 });
  assert.equal(session.syncing, true);
  assert.equal(session.live, 100);
  hub.emit({ type: "synced", session: "s1" });
  assert.equal(session.syncing, false);
});

test("同步中卡片不能回复（按钮和快捷键都走这里），追上后照常", () => {
  const { store, hub, session } = setup();
  hub.emit({ type: "attached", session: "s1", live: 100 });
  const card = replayToApproval(hub, session);
  store.allow(session, card);
  store.deny(session, card, "不行");
  assert.equal(hub.replies().length, 0, "可能早就在别处回答过了");
  assert.equal(card.sent, false);
  hub.emit({ type: "synced", session: "s1" });
  store.allow(session, card);
  assert.equal(hub.replies().length, 1);
});

test("旧 hubd 不发 attached：不进同步中，卡片照常能回（否则会一直锁着）", () => {
  const { store, hub, session } = setup();
  const card = replayToApproval(hub, session);
  assert.equal(session.syncing, false);
  store.allow(session, card);
  assert.equal(hub.replies().length, 1);
});

test("reset：清空这个会话已显示的内容，等重新回放", () => {
  const { hub, session } = setup();
  hub.emit({ type: "attached", session: "s1", live: 100 });
  replayToApproval(hub, session);
  assert.ok(session.thread.items.length > 0);
  hub.emit({ type: "reset", session: "s1" });
  assert.equal(session.thread.items.length, 0);
  assert.equal(firstAsk(session.thread), undefined);
  assert.equal(session.syncing, true, "客户端已经从头重订，等它的 attached 和事件");
});

// ---- 本机缓存（设置里的面板）----

test("本机缓存面板：打开时查位置和占用，清空后更新", async () => {
  const { store, hub } = setup();
  hub.onCache(async (op) => ({ path: "D:\\cache", bytes: op === "clear" ? 0 : 2048, limit: 2 ** 31, movable: true }));
  store.openCache();
  await settle();
  assert.equal(store.cache.open, true);
  assert.deepEqual(store.cache.info, { path: "D:\\cache", bytes: 2048, limit: 2 ** 31, movable: true });
  store.clearCache();
  await settle();
  assert.equal(store.cache.info?.bytes, 0);
  assert.deepEqual(hub.cacheCalls.map((c) => c.op), ["info", "clear"]);
});

test("清空本机缓存时，窗口里记着的图片也一起清掉", async () => {
  const { store, hub } = setup();
  hub.onCache(async (op) => ({ path: "D:\\cache", bytes: op === "clear" ? 0 : 2048, limit: 2 ** 31, movable: true }));
  rememberImage("clear@1#0", { mediaType: "image/png", data: "iVBORw0KGgo" });
  store.clearCache();
  await settle();
  assert.equal(recallImage("clear@1#0"), undefined);
});

test("改缓存位置失败：位置不变，显示原因；成功后显示新位置", async () => {
  const { store, hub } = setup();
  let moves = 0;
  hub.onCache(async (op) => {
    if (op === "move" && ++moves === 1) throw "不能放在现在的缓存文件夹里面";
    return { path: op === "move" ? "E:\\cchub-cache" : "D:\\cache", bytes: 10, limit: 2 ** 31, movable: true };
  });
  store.openCache();
  await settle();
  store.moveCache();
  await settle();
  assert.equal(store.cache.info?.path, "D:\\cache");
  assert.match(store.cache.error ?? "", /现在的缓存文件夹/);
  store.moveCache();
  await settle();
  assert.equal(store.cache.info?.path, "E:\\cchub-cache");
  assert.equal(store.cache.error, null);
});

test("改缓存上限：把新上限交给本机，显示删完后的占用", async () => {
  const { store, hub } = setup();
  hub.onCache(async (op, limit) => ({ path: "D:\\cache", bytes: op === "limit" ? 400 : 900, limit: limit ?? 2 ** 31, movable: true }));
  store.openCache();
  await settle();
  store.setCacheLimit(500 * 2 ** 20);
  await settle();
  assert.deepEqual(hub.cacheCalls.at(-1), { op: "limit", limit: 500 * 2 ** 20 });
  assert.equal(store.cache.info?.limit, 500 * 2 ** 20);
  assert.equal(store.cache.info?.bytes, 400);
});

// ---- 带截图的消息 ----

test("带截图的消息：图片随这条消息发出；紧接着发的文字排在它后面", async () => {
  const { store, hub, session } = setup();
  store.sendText(session, "看图", [{ mediaType: "image/png", data: "iVBORw0KGgo" }]);
  store.sendText(session, "再说一句");
  await settle();
  const users = hub.users();
  assert.equal(users.length, 2);
  assert.deepEqual(users[0].body.message.content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo" } },
    { type: "text", text: "看图" },
  ]);
  assert.equal(users[1].body.message.content, "再说一句");
});

test("截图压不进一条消息（文字已经把一条消息占满）：这条标失败，不发出", async () => {
  const { store, hub, session } = setup();
  store.sendText(session, "字".repeat(400_000), [{ mediaType: "image/png", data: "iVBORw0KGgo" }]);
  await settle();
  assert.equal(hub.users().length, 0);
  const item = session.thread.items.find((i) => i.kind === "user");
  assert.equal(item?.kind === "user" && item.state, "failed");
});

test("重命名：去掉首尾空白后发给 hubd 并立即改本地标题，没变或为空时不发", () => {
  const { store, hub, session } = setup(false, false);
  store.askRename(session);
  assert.equal(store.renaming, session);
  store.rename(session, "  新标题  ");
  assert.equal(store.renaming, null);
  assert.equal(session.title, "新标题");
  assert.deepEqual(hub.of("rename"), [{ type: "rename", session: "s1", title: "新标题" }]);
  store.rename(session, "新标题");
  store.rename(session, "   ");
  assert.equal(hub.of("rename").length, 1);
});

// ---- 对话里派活、讨论那一块的后台输出（「协同」C） ----

test("派活那一块展开时按路径读后台输出：回来的存进按路径的缓存，不动后台任务窗格正在看的那份；没人要的路径不存", () => {
  const { store, hub } = setup();
  const exec = "/tmp/claude-0/-w/s/tasks/bexec.output";
  const pane = "/tmp/claude-0/-w/s/tasks/bpane.output";
  store.readTaskOutput(pane);
  store.readExecOutput(exec);
  assert.deepEqual(hub.of("task_output").map((m) => m.path), [pane, exec]);
  assert.deepEqual(store.execOutputs.get(exec), { text: null, error: null }, "读的时候先是“正在读取”");
  hub.emit({ type: "task_output", path: exec, text: "讨论 …", error: null });
  assert.deepEqual(store.execOutputs.get(exec), { text: "讨论 …", error: null });
  assert.deepEqual(store.taskOutput, { path: pane, text: null, error: null });
  hub.emit({ type: "task_output", path: pane, text: "窗格的输出", error: null });
  assert.deepEqual(store.taskOutput, { path: pane, text: "窗格的输出", error: null });
  assert.equal(store.execOutputs.has(pane), false);
  hub.emit({ type: "task_output", path: "/tmp/claude-0/-w/s/tasks/other.output", text: "x", error: null });
  assert.equal(store.execOutputs.size, 1);
});

test("后台输出的缓存最多留 16 份，先读的先丢；读不到时记下原因", () => {
  const { store, hub } = setup();
  for (let i = 0; i < 17; i++) store.readExecOutput(`/tmp/claude-0/-w/s/tasks/b${i}.output`);
  assert.equal(store.execOutputs.size, 16);
  assert.equal(store.execOutputs.has("/tmp/claude-0/-w/s/tasks/b0.output"), false);
  hub.emit({ type: "task_output", path: "/tmp/claude-0/-w/s/tasks/b16.output", text: null, error: "输出文件读取失败，可能已被清理" });
  assert.deepEqual(store.execOutputs.get("/tmp/claude-0/-w/s/tasks/b16.output"), { text: null, error: "输出文件读取失败，可能已被清理" });
});

// ---- 智能体的专属对话（设备页点开一个智能体，右边和它的对话；设计仓库 plans/agent-tune.md） ----

const OWN = "ag_laptop_chatgpt_mjgv8jk0";
const registry = (keys: string[], settings: object = {}, adding: object[] = []) => ({
  type: "agents", op: "list", error: null,
  json: JSON.stringify({
    version: 1, settings: { auto: false, tz: "Asia/Shanghai", gate_model: "haiku", ...settings }, adding,
    agents: keys.map((key) => ({
      key, device: key.split("/")[0], exec: key.split("/")[1], enabled: true, model: "", effort: "", efforts: [], models: [], notes: "", scratch: "", online: true, login: "已登录",
      tier: "write", company: true, works: true, stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 },
    })),
  }),
});

test("专属对话不进侧栏、找回列表、最近工作区；它等你时算在设备图标的角标里，点通知打开的是设备页里的那个智能体", () => {
  const { store, hub } = setup();
  const active = Date.now() / 1000;
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true, { active }), sessionInfo(OWN, true, { cwd: "/home", active }), sessionInfo("ag_laptop_chatgpt_mjgv8jjz", false, { cwd: "/home", active, archived: true })] });
  assert.deepEqual(store.mainSessions().map((s) => s.id), ["s1"]);
  assert.deepEqual(store.archivedSessions(), []);
  assert.deepEqual(store.recentWorkspaces(), ["/work"]);
  assert.equal(store.ownChat("laptop/chatgpt")?.id, OWN);
  assert.equal(store.agentsWaiting(), 0);
  hub.emit(event(OWN, 1, recording("approval").find((line) => JSON.parse(line).request?.subtype === "can_use_tool")!));
  assert.equal(store.agentsWaiting(), 1);
  store.select(OWN);
  assert.deepEqual([store.view, store.agents.selected, store.selected], ["agents", "laptop/chatgpt", null]);
});

test("和智能体说第一句：编号里写着是谁、什么时候开的，标题现成（不用起，写上第一句）；在 /home、默认 Sonnet；不切走，不拿新会话页选的「协同」", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" });
  store.setCollab(NEW_DRAFT, { mode: "off" } as Collab);
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_390_400_000 });
  store.openOwnChat("laptop/chatgpt", "别让它改代码");
  const [start] = hub.of("start");
  assert.deepEqual(start, { type: "start", session: OWN, cwd: "/home", title: "和 laptop 的 ChatGPT 对话：别让它改代码", prompt: undefined, model: "sonnet" });
  assert.deepEqual(hub.users().map((m) => [m.session, m.body.message.content]), [[OWN, "别让它改代码"]]);
  assert.equal(store.ownChat("laptop/chatgpt")?.id, OWN);
  assert.deepEqual([store.selected, store.canGo(-1)], [null, false], "不切走，也不进后退历史");
  assert.deepEqual(hub.of("agents").filter((m) => m.op === "session-set"), []);
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "off" }, "选的还在，给真的新会话用");
});

test("智能体移除了：读到的登记表里没有它，它的专属对话就收起来；登记表读坏了、一个都没有时不动", () => {
  const { store, hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true), sessionInfo(OWN, false, { cwd: "/home" })] });
  hub.emit(registry(["laptop/chatgpt", "server/grok"]));
  hub.emit(registry([]));
  hub.emit(registry(["server/grok"], { broken: "第 3 行不是 JSON" }));
  assert.deepEqual(hub.of("archive"), []);
  hub.emit(registry(["server/grok"]));
  assert.deepEqual(hub.of("archive"), [{ type: "archive", session: OWN, archived: true }]);
  assert.equal(store.ownChat("laptop/chatgpt"), undefined);
  hub.emit(registry(["server/grok"]));
  assert.equal(hub.of("archive").length, 1);
});

test("点了“添加”：在它自己的专属对话里说第一句，停在它那一页（手机上盖着的列表收起来），服务器记下是哪个对话在加", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" }, registry(["laptop/chatgpt"]));
  store.openDrawer();
  store.addAgent("laptop/grok", "Grok");
  const chat = store.ownChat("laptop/grok")!;
  assert.deepEqual(hub.users().map((m) => [m.session, m.body.message.content]), [[chat.id, "把 Grok 加到 laptop 上"]]);
  assert.deepEqual([store.view, store.agents.current, store.showDrawer, store.selected], ["agents", "laptop/grok", false, null]);
  assert.deepEqual(hub.of("agents").filter((m) => m.op === "adding-session").map((m) => JSON.parse(m.body as string)), [{ device: "laptop", kind: "grok", session: chat.id }]);
});

test("刚说过“先不装了”又点添加：接着用还开着的那个对话，不另开一个（另开的话，旧的再也没人关）", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" }, { type: "sessions", sessions: [sessionInfo(OWN, true, { cwd: "/home" })] });
  hub.emit(registry(["server/grok"]));
  store.addAgent("laptop/chatgpt", "ChatGPT");
  assert.deepEqual([...store.sessions.keys()], ["s1", OWN]);
  assert.deepEqual(hub.users().map((m) => [m.session, m.body.message.content]), [[OWN, "把 ChatGPT 加到 laptop 上"]]);
  assert.equal(JSON.parse(hub.of("agents").find((m) => m.op === "adding-session")!.body as string).session, OWN);
});

test("登记表里没有它，但正在添加、或对话还开着（移除它的就是这个对话，还没说完）：先不关", () => {
  const { hub } = setup();
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true), sessionInfo(OWN, true, { cwd: "/home" })] });
  hub.emit(registry(["server/grok"]));
  assert.deepEqual(hub.of("archive"), []);
  hub.emit({ type: "status", session: OWN, running: false });
  hub.emit(registry(["server/grok"], {}, [{ key: "laptop/chatgpt", kind: "chatgpt" }]));
  assert.deepEqual(hub.of("archive"), []);
  hub.emit(registry(["server/grok"]));
  assert.equal(hub.of("archive").length, 1);
});

test("替你在它的专属对话里说一句（建议句、移除）：还没说过话就开一个；闲着直接说；正忙就排着", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" });
  store.tellAgent("laptop/chatgpt", "它能干什么？");
  const chat = store.ownChat("laptop/chatgpt")!;
  assert.deepEqual(hub.users().map((m) => [m.session, m.body.message.content]), [[chat.id, "它能干什么？"]]);
  store.tellAgent("laptop/chatgpt", "别让它改代码");
  assert.deepEqual(chat.queue.map((q) => [q.text, q.mode]), [["别让它改代码", "wait"]]);
  chat.queue = [];
  hub.emit(event(chat.id, 1, JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 9, num_turns: 1 })));
  store.tellAgent("laptop/chatgpt", "换个更强的模型");
  assert.equal(hub.users().at(-1)!.body.message.content, "换个更强的模型");
  assert.equal(hub.of("start").length, 1);
});

test("专属对话能新开、能翻以前的：选哪个就一直是哪个；点了新开、说出第一句才真的开；建议句说给正看着的那个", () => {
  const { store, hub } = setup();
  const [a, b, closed] = ["ag_laptop_chatgpt_mjgv8jk0", "ag_laptop_chatgpt_mjgv8jk1", "ag_laptop_chatgpt_mjgv8jk2"];
  hub.emit({ type: "connection", state: "connected" }, { type: "sessions", sessions: [
    sessionInfo(a, true, { cwd: "/home", active: 300 }), sessionInfo(b, true, { cwd: "/home", active: 200 }),
    sessionInfo(closed, false, { cwd: "/home", active: 400, archived: true }), sessionInfo("ag_server_grok_mjgv8jk0", true, { cwd: "/home", active: 900 }),
  ] });
  assert.deepEqual(store.ownChats("laptop/chatgpt").map((s) => s.id), [closed, a, b]);
  assert.equal(store.ownChat("laptop/chatgpt")?.id, a, "没选过：最近说过话、没收起来的");
  store.viewOwnChat(store.ownChat("laptop/chatgpt")!);
  hub.emit({ type: "sessions", sessions: [sessionInfo(b, true, { cwd: "/home", active: 800 })] });
  assert.equal(store.ownChat("laptop/chatgpt")?.id, a, "正看着的不会因为别的设备上聊了另一个就自己换掉");

  store.pickOwnChat("laptop/chatgpt", closed);
  assert.deepEqual(hub.of("archive"), [{ type: "archive", session: closed, archived: false }], "收起来的先恢复，才接得上");
  assert.equal(store.ownChat("laptop/chatgpt")?.id, closed);

  store.pickOwnChat("laptop/chatgpt", null);
  assert.equal(store.ownChat("laptop/chatgpt"), undefined, "新开一个：先是空白的");
  store.tellAgent("laptop/chatgpt", "它能干什么？");
  const fresh = store.ownChat("laptop/chatgpt")!;
  assert.ok(![a, b, closed].includes(fresh.id));
  assert.deepEqual(hub.of("start").map((m) => m.session), [fresh.id]);
  assert.equal(store.ownChats("laptop/chatgpt").length, 4, "旧的都还在");
  store.pickOwnChat("laptop/chatgpt", b);
  store.tellAgent("laptop/chatgpt", "换个更强的模型");
  assert.deepEqual(hub.users().map((m) => [m.session, m.body.message.content]), [[fresh.id, "它能干什么？"], [b, "换个更强的模型"]]);
  assert.equal(store.ownChat("server/grok")?.id, "ag_server_grok_mjgv8jk0", "各个智能体各选各的");
});

test("不是正看着的那个专属对话在等你：图标上的数照样算它，点通知打开的就是它", () => {
  const { store, hub } = setup();
  const [a, b] = ["ag_laptop_chatgpt_mjgv8jk0", "ag_laptop_chatgpt_mjgv8jk1"];
  hub.emit({ type: "sessions", sessions: [sessionInfo(a, true, { cwd: "/home", active: 300 }), sessionInfo(b, true, { cwd: "/home", active: 200 })] });
  hub.emit(event(b, 1, recording("approval").find((line) => JSON.parse(line).request?.subtype === "can_use_tool")!));
  assert.equal(store.ownChat("laptop/chatgpt")?.id, a);
  assert.equal(store.agentsWaiting(), 1);
  store.select(b);
  assert.deepEqual([store.view, store.agents.selected, store.ownChat("laptop/chatgpt")?.id], ["agents", "laptop/chatgpt", b]);
});

test("专属对话里说完一轮，设备页开着就重读登记表（移除了、不加了，左边跟着变）；普通对话、回放历史不读", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" }, { type: "sessions", sessions: [sessionInfo("s1", true), sessionInfo(OWN, true, { cwd: "/home" })] });
  store.agents.setOpen(true);
  const turn = (session: string, seq: number) => [
    event(session, seq, JSON.stringify({ type: "assistant", message: { id: `m${seq}`, content: [{ type: "text", text: "移除好了" }] } })),
    event(session, seq + 1, JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 9, num_turns: 1 })),
  ];
  hub.emit(...turn("s1", 1), { type: "attached", session: OWN, live: 10 }, ...turn(OWN, 1));
  assert.deepEqual(hub.of("agents"), []);
  hub.emit({ type: "synced", session: OWN }, turn(OWN, 11)[0]);
  assert.deepEqual(hub.of("agents"), [], "还没说完");
  hub.emit(turn(OWN, 11)[1]);
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "changes"]);
});

test("对话里改好了智能体的一项（命令输出里有 said）：设备页开着就重读登记表和托管记录，左边马上跟着变；回放历史时不重读", () => {
  const { store, hub } = setup();
  hub.emit({ type: "connection", state: "connected" });
  store.agents.setOpen(true);
  const line = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "b1", content: '{"ok": true, "path": "agents.laptop/chatgpt.tier", "value": "read", "said": "项目只能看，不能改"}' }] } });
  hub.emit({ type: "attached", session: "s1", live: 10 }, event("s1", 3, line));
  assert.deepEqual(hub.of("agents"), []);
  hub.emit({ type: "synced", session: "s1" }, event("s1", 11, line));
  assert.deepEqual(hub.of("agents").map((m) => m.op), ["list", "changes"]);
});

// ---- 重新打开进程已经结束的会话 ----

const line = (value: object) => JSON.stringify(value);
const calls = (id: string, name: string, input: object) => line({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] } });

test("重新打开进程已经结束的会话：服务器先报没在运行、再回放日志，追上时按进程没了收尾，不会一直“等你”", () => {
  const { store, hub, session } = setup(false, false);
  hub.emit({ type: "attached", session: "s1", live: 100 }, { type: "status", session: "s1", running: false });
  hub.emit(
    event("s1", 1, INIT),
    event("s1", 2, calls("p1", "PushNotification", { message: "请在电脑上登录" })),
    event("s1", 3, calls("w1", "Bash", { command: "until check; do sleep 5; done", description: "等用户登录", run_in_background: true })),
    event("s1", 4, line({ type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "w1", is_backgrounded: true })),
    event("s1", 5, line({ type: "result", subtype: "success" })),
  );
  hub.emit({ type: "synced", session: "s1" });
  assert.equal(store.waits(session), false);
  assert.deepEqual(session.thread.items.flatMap((i) => (i.kind === "remind" ? [i.state] : [])), ["past"]);
  assert.equal(runningTasks(session.thread).length, 0, "后台任务也停了");
});

test("追上时只认这次订阅报的“没在运行”：上次订阅留下的不算，别的设备上接着聊的卡片不能清掉", () => {
  const { hub, session } = setup();
  hub.emit({ type: "status", session: "s1", running: false }, { type: "attached", session: "s1", live: 100 });
  const card = replayToApproval(hub, session);
  hub.emit({ type: "synced", session: "s1" });
  assert.equal(firstAsk(session.thread), card, "还在等你批准");
  hub.emit({ type: "status", session: "s1", running: true });
  assert.equal(firstAsk(session.thread), card);
});
