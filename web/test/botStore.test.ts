// bot 对话接进 Store 后的行为：订阅、点按钮发出什么、回执和回显、打开 bot、已读。用假 hub 驱动整个 Store。
// 浏览器全局的桩和假 hub 在 fakeStore.ts，它必须排在 store.ts 前面导入。
import { event, fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { botView, pendingStage, type CardLine } from "../src/bots.ts";
import { Store } from "../src/store.ts";

const RAW = readFileSync(new URL("../../testdata/bots/lines.jsonl", import.meta.url), "utf8").trim().split("\n");
const BOTS = [
  { id: "@demo-a", title: "演示 A", updated: 100, running: true },
  { id: "@demo-b", title: "演示 B", updated: 50, running: true },
];
const line = (o: object) => JSON.stringify({ v: 1, at: "2026-12-11T01:00:00Z", src: "x", ...o });

beforeEach(() => storage.clear());

function setup(bots: unknown = BOTS) {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, bots });
  return { store, hub };
}

/** 发给 bot 的输入（会话 s1 在运行，Store 还会给它发 initialize）。 */
const botInputs = (hub: ReturnType<typeof fakeHub>) => hub.inputs().filter((m) => m.session.startsWith("@"));

/** 把样本的前 `count` 行推给 @demo-a，像订阅后 hubd 回放的那样。 */
function replay(hub: ReturnType<typeof fakeHub>, count = RAW.length, key = "@demo-a") {
  hub.emit({ type: "attached", session: key, live: 1_000_000 });
  RAW.slice(0, count).forEach((raw, i) => hub.emit(event(key, i * 100, raw)));
  hub.emit({ type: "synced", session: key });
}

test("列表带 bot 就订阅每一个；没带（旧 hubd、没配）就不显示 bot", () => {
  const { store, hub } = setup();
  assert.deepEqual(hub.of("attach").map((m) => m.session).sort(), ["@demo-a", "@demo-b", "s1"]);
  assert.ok(store.bots.available);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, bots: BOTS });
  assert.equal(hub.of("attach").length, 3, "订过的不再订");
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null });
  assert.ok(!store.bots.available);
});

test("bot 的行进它自己的对话，不当成会话", () => {
  const { store, hub } = setup();
  replay(hub);
  assert.equal(store.bots.chats.get("@demo-a")!.lines.length, 28);
  assert.equal(store.bots.chats.get("@demo-b")!.lines.length, 0);
  assert.ok(!store.sessions.has("@demo-a"));
  hub.emit({ type: "status", session: "@demo-a", running: false });
  assert.equal(store.bots.chats.get("@demo-a")!.running, false);
});

test("点批准：发出带卡片哈希和 seen 的输入；回执了是已送达，回显和卡片状态到了算办完", () => {
  const { store, hub } = setup();
  replay(hub, 3);
  const chat = store.bots.chats.get("@demo-a")!;
  const card = chat.lines[2] as CardLine;
  store.bots.act("@demo-a", { kind: "card", action: "approve", card: card.card, hash: card.hash, label: "批准" }, botView(chat.lines).seen);
  const [input] = botInputs(hub);
  assert.equal(input.session, "@demo-a");
  assert.deepEqual(input.body, { kind: "action", action: "approve", card: "3f9a2c", hash: card.hash, seen: 3 });
  const [pending] = chat.pending;
  assert.equal(pending.id, input.id);
  assert.equal(pendingStage(pending, chat.lines, true, Date.now()), "sending");
  hub.ack(input);
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "delivered");
  hub.emit(event("@demo-a", 300, line({ n: 4, kind: "user", id: input.id, text: "批准「深挖 owner/repo」", seen: 3, via: { login: "", node: "" } })));
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "echoed");
  hub.emit(event("@demo-a", 400, line({ n: 5, kind: "card_state", card: "3f9a2c", state: "approved" })));
  assert.deepEqual(chat.pending, []);
});

test("回执报错：说明原因，可以再点；再点的顶替上一次", () => {
  const { store, hub } = setup();
  replay(hub, 3);
  const chat = store.bots.chats.get("@demo-a")!;
  const card = chat.lines[2] as CardLine;
  const approve = { kind: "card" as const, action: "approve", card: card.card, hash: card.hash, label: "批准" };
  store.bots.act("@demo-a", approve, 3);
  hub.ack(botInputs(hub)[0], "invalid");
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "failed");
  assert.match(chat.pending[0].error ?? "", /不认/);
  store.bots.act("@demo-a", approve, 3);
  assert.equal(chat.pending.length, 1);
  assert.equal(chat.pending[0].id, botInputs(hub)[1].id);
});

test("条目和静音的按钮：输入格式同收件样本", () => {
  const { store, hub } = setup();
  replay(hub);
  store.bots.act("@demo-a", { kind: "item", action: "useful", n: 2, no: 1, label: "有用" }, 28);
  store.bots.act("@demo-a", { kind: "settings", muted: false }, 28);
  assert.deepEqual(botInputs(hub).map((m) => m.body), [
    { kind: "action", action: "useful", item: { n: 2, no: 1 }, seen: 28 },
    { kind: "settings", muted: false, seen: 28 },
  ]);
});

test("打字：发出去掉首尾空白、带 seen 的输入；回执、回显、回话依次到了，等的那条跟着走、最后去掉", () => {
  const { store, hub } = setup();
  replay(hub);
  const chat = store.bots.chats.get("@demo-a")!;
  assert.equal(store.bots.say("@demo-a", "  第 1 条没用\n", 28), true);
  const [input] = botInputs(hub);
  assert.deepEqual(input.body, { kind: "text", text: "第 1 条没用", seen: 28 });
  assert.equal(chat.pending[0].id, input.id);
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "sending");
  hub.ack(input);
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "delivered");
  hub.emit(event("@demo-a", 3000, line({ n: 29, kind: "user", id: input.id, text: "第 1 条没用", seen: 28, via: { login: "", node: "" } })));
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "echoed");
  hub.emit(event("@demo-a", 3100, line({ n: 30, kind: "reply", for: input.id, text: "记下了：第 1 条没用。说“撤回”可以撤掉。" })));
  assert.deepEqual(chat.pending, []);
});

test("连着说两句：各等各的，不互相顶替", () => {
  const { store, hub } = setup();
  replay(hub);
  store.bots.say("@demo-a", "第 1 条没用", 28);
  store.bots.say("@demo-a", "第 2 条有用", 28);
  assert.equal(botInputs(hub).length, 2);
  assert.deepEqual(store.bots.chats.get("@demo-a")!.pending.map((p) => p.id), botInputs(hub).map((m) => m.id));
});

test("空的、太长的、同步中的不发；“系统”对话不能打字", () => {
  const { store, hub } = setup([...BOTS, { id: "@_system", title: "系统", updated: 10, running: true }]);
  replay(hub);
  assert.equal(store.bots.say("@demo-a", " \n ", 28), false);
  assert.equal(store.bots.say("@demo-a", "字".repeat(6000), 28), false);
  hub.emit({ type: "attached", session: "@demo-b", live: 1000 });
  assert.equal(store.bots.say("@demo-b", "要", 0), false, "同步中显示的可能是旧的");
  assert.equal(store.bots.say("@_system", "撤回", 0), false);
  assert.deepEqual(botInputs(hub), []);
});

test("没送到的可以重发：同一个编号、一字不差（bot 服务按编号只办一次）", () => {
  const { store, hub } = setup();
  replay(hub);
  const chat = store.bots.chats.get("@demo-a")!;
  store.bots.say("@demo-a", "第 1 条没用", 28);
  const [first] = botInputs(hub);
  hub.ack(first, "stalled");
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "failed");
  store.bots.retry("@demo-a", first.id);
  const [, second] = botInputs(hub);
  assert.equal(second.id, first.id);
  assert.equal(second.line, first.line);
  assert.equal(chat.pending.length, 1);
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "sending");
  hub.ack(second);
  assert.equal(pendingStage(chat.pending[0], chat.lines, true, Date.now()), "delivered");
});

test("打开 bot 切到 bot 视图；选会话回到会话视图；后退回到那个 bot", () => {
  const { store } = setup();
  store.select("@demo-a");
  assert.equal(store.view, "bots");
  assert.equal(store.bots.selected, "@demo-a");
  store.select("s1");
  assert.equal(store.view, "home");
  assert.equal(store.selected, "s1");
  store.go(-1);
  assert.equal(store.view, "bots");
  assert.equal(store.bots.selected, "@demo-a");
});

test("手机返回键：bot 对话 → bot 列表 → 会话列表 → 退到后台", () => {
  const { store } = setup();
  store.select("@demo-a");
  assert.equal(store.back(), true);
  assert.equal(store.showDrawer, true);
  assert.equal(store.back(), true);
  assert.equal(store.view, "home");
  assert.equal(store.back(), false);
});

test("服务器不再有 bot：bot 视图回到会话", () => {
  const { store, hub } = setup();
  store.select("@demo-a");
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, bots: null });
  assert.equal(store.view, "home");
  assert.equal(store.bots.selected, null);
});

test("第一次同步完已有的都算读过；之后来的算未读，看过就清，记在本机", () => {
  const { store, hub } = setup();
  replay(hub, 20);
  const chat = store.bots.chats.get("@demo-a")!;
  assert.equal(store.bots.unread(chat), 0);
  RAW.slice(20, 27).forEach((raw, i) => hub.emit(event("@demo-a", 3000 + i, raw)));
  // n 21～27：card、card_state、user、card_state、reply、notice、reply
  assert.equal(store.bots.unread(chat), 4);
  store.bots.markRead("@demo-a");
  assert.equal(store.bots.unread(chat), 0);
  assert.deepEqual(JSON.parse(storage.getItem("cchub.botRead")!), { "@demo-a": 27 });
});

test("等你批准的卡片数（图标栏的角标）", () => {
  const { store, hub } = setup();
  replay(hub, 3);
  const card = store.bots.chats.get("@demo-a")!.lines[2] as CardLine;
  assert.equal(store.bots.openCount(card.expires - 1000), 1);
  assert.equal(store.bots.openCount(card.expires), 0);
});

test("连上服务器先按上次的列表订阅，连不上也能从本机缓存看；换了服务器不订", async () => {
  storage.setItem("cchub.url", "ws://hub");
  storage.setItem("cchub.bots", JSON.stringify({ url: "ws://hub", bots: [{ id: "@demo-a", title: "演示 A" }] }));
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  assert.deepEqual(hub.of("attach").map((m) => m.session), ["@demo-a"]);
  assert.equal(store.bots.chats.get("@demo-a")?.title, "演示 A");

  storage.setItem("cchub.url", "ws://other");
  const other = fakeHub();
  new Store(other.hub);
  await settle();
  assert.deepEqual(other.of("attach"), []);
});

test("连接时列表马上就到（同一轮里）：bot 不被清掉，先选好的 bot 还在", async () => {
  storage.setItem("cchub.url", "ws://hub");
  const hub = fakeHub();
  const send = hub.hub.send;
  hub.hub.send = async (msg) => {
    await send(msg);
    if (msg.type === "list") hub.emit({ type: "sessions", sessions: [], mem_available_mb: null, bots: BOTS });
  };
  const store = new Store(hub.hub);
  store.select("@demo-b");
  await settle();
  assert.ok(store.bots.available);
  assert.equal(store.bots.selected, "@demo-b");
  assert.equal(store.view, "bots");
});

test("中途换了服务器：丢掉旧服务器的 bot，等新服务器的列表", async () => {
  storage.setItem("cchub.url", "ws://hub");
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  hub.emit({ type: "sessions", sessions: [], mem_available_mb: null, bots: BOTS });
  store.select("@demo-a");
  await store.connect("ws://other");
  assert.ok(!store.bots.available);
  assert.equal(store.bots.selected, null);
});

test("列表到了记下来（下次先订阅），列表里没有的 bot 连已读一起删掉", () => {
  storage.setItem("cchub.botRead", JSON.stringify({ "@demo-gone": 3 }));
  const { store, hub } = setup();
  replay(hub, 3);
  void store;
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem("cchub.botRead")!)), ["@demo-a"]);
});
