import { event, fakeHub, sessionInfo, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { collabLabel, collabTag, executorDefaults, lastCollabTag, parseOptions, splitCollab, validModelName, withCollab } from "../src/collab.ts";
import { threadHistory } from "../src/history.ts";
import { newThread } from "../src/model.ts";
import { recordSentHistory, savedCollab, sentHistory } from "../src/storage.ts";
import { Store } from "../src/store.ts";

const setting = { enabled: true, executor: "codex", model: "auto", effort: "xhigh", fast: true };
const tag = '<cc-collab executor="codex" model="auto" effort="xhigh" fast="on" />';
const off = "<cc-collab off />";

beforeEach(() => { storage.clear(); mock.timers.enable({ apis: ["setTimeout"] }); });
afterEach(() => mock.timers.reset());

test("固定属性顺序，省略执行器不支持的项", () => {
  assert.equal(collabTag(setting), tag);
  const basic = { enabled: true, executor: "other", model: "m1" };
  assert.equal(collabTag(basic), '<cc-collab executor="other" model="m1" />');
  assert.equal(collabTag({ ...basic, effort: "low" }), '<cc-collab executor="other" model="m1" effort="low" />');
  assert.equal(collabTag({ ...basic, fast: false }), '<cc-collab executor="other" model="m1" fast="off" />');
  assert.equal(collabLabel({ ...basic, fast: false }), "other · m1 · 标准速度");
  assert.equal(collabTag({ ...setting, enabled: false }), off);
});

test("只在设置变化时附上标签，命令保持原文", () => {
  assert.equal(withCollab("a"), "a");
  assert.equal(withCollab("a", setting), "a\n\n" + tag);
  assert.equal(withCollab("b", setting, tag), "b");
  assert.equal(withCollab("c", undefined, tag), "c\n\n" + off);
  assert.equal(withCollab("d", undefined, off), "d");
  assert.equal(withCollab("e", setting, off), "e\n\n" + tag);
  assert.equal(withCollab("/compact 现在", setting), "/compact 现在");
});

test("只认用户消息末尾的标签，历史保留正文里的示例", () => {
  const thread = newThread();
  const mid = `示例 ${off} 在这里`;
  thread.items.push({ kind: "user", id: "1", text: withCollab(mid, setting) },
    { kind: "user", id: "2", text: mid }, { kind: "text", id: "3", text: off, live: false });
  assert.equal(lastCollabTag(thread), tag);
  assert.deepEqual(splitCollab(mid), { text: mid });
  assert.deepEqual(splitCollab(mid + "\n\n" + tag), { text: mid, tag, label: "codex · 自动 · xhigh · fast" });
  thread.items.push({ kind: "user", id: "4", text: "关\n\n" + off });
  assert.equal(lastCollabTag(thread), off);
  assert.equal(splitCollab(off).label, "已关闭");
  assert.deepEqual(threadHistory(thread), [mid, mid, "关"]);
  recordSentHistory(mid + "\n\n" + tag);
  assert.deepEqual(sentHistory(), [mid]);
  assert.deepEqual(JSON.parse(storage.getItem("cchub.sentHistory")!), [mid]);
});

test("自填模型名只接受 1 到 64 个指定字符", () => {
  for (const name of ["Z", "gpt-6.2_astra", "a".repeat(64)]) assert.ok(validModelName(name));
  for (const name of ["", "a".repeat(65), "模型", "part/name", "a b", 'a"', "a\n"]) assert.ok(!validModelName(name));
});

test("强度默认「自动」（有强度可选时），fast 默认值来自本次读取", () => {
  const executor = { id: "other", name: "other", available: true, detectedAt: "", note: "", models: [],
    efforts: ["mid"], defaultEffort: "mid", fast: true, defaultFast: false };
  assert.deepEqual(executorDefaults(executor), { enabled: true, executor: "other", model: "auto", effort: "auto", fast: false });
  assert.deepEqual(executorDefaults({ ...executor, efforts: [], fast: false }), { enabled: true, executor: "other", model: "auto" });
  assert.deepEqual(parseOptions(JSON.stringify({ executors: [executor] })), { executors: [executor] });
  assert.ok("error" in parseOptions('{"executors":[{}]}'));
});

test("设置损坏时按空处理，新建及侧边草稿分别搬到对应会话", () => {
  for (const raw of ["?", "null", "42", "[{}]", '{"a":null}', '{"a":{"enabled":"off","model":"m"}}']) {
    storage.setItem("cchub.collab", raw);
    assert.deepEqual(savedCollab(), {});
  }
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [], mem_available_mb: null, features: ["fork"] });
  store.setCollab("", setting);
  store.newSession("任务\n详情", "/work", "");
  const main = store.sessions.get(store.selected!)!;
  assert.deepEqual(savedCollab(), { [main.id]: setting });
  assert.equal(hub.of("start")[0].title, "任务");
  assert.equal(hub.of("start")[0].prompt, "任务\n详情");
  assert.equal(hub.users()[0].body.message.content, "任务\n详情\n\n" + tag);

  main.thread.claudeSessionId = "main";
  const sideSetting = { ...setting, model: "solo", fast: false };
  store.setCollab(`side:${main.id}`, sideSetting);
  store.forkSession(main, "侧边");
  const side = store.sideSession(main.id)!;
  assert.equal(hub.users()[1].body.message.content, withCollab("侧边", sideSetting));
  assert.equal(hub.of("start")[1].prompt, "侧边");
  assert.deepEqual(new Store(fakeHub().hub).collab, { [main.id]: setting, [side.id]: sideSetting });
});

test("其他设备写入的历史、即时插入和合并排队采用同一标签规则", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s", true)], mem_available_mb: null });
  const session = store.sessions.get("s")!;
  hub.emit(event("s", 0, JSON.stringify({ type: "user", uuid: "remote", message: { content: "远端\n\n" + tag } })));
  store.setCollab("s", setting);
  store.sendText(session, "不重复");
  assert.equal(hub.users()[0].body.message.content, "不重复");
  hub.ack(hub.users()[0]);
  const changed = { ...setting, effort: "low" };
  store.setCollab("s", changed);
  store.enqueue(session, "插入", "insert");
  const insert = hub.users()[1];
  assert.equal(insert.body.message.content, withCollab("插入", changed, tag));
  hub.ack(insert);
  hub.emit(event("s", 1, insert.line));
  store.setCollab("s", { ...setting, enabled: false });
  store.enqueue(session, "等结束", "wait");
  store.enqueue(session, "第二行", "wait");
  hub.emit(event("s", 2, JSON.stringify({ type: "result", subtype: "success" })));
  assert.equal(hub.users()[2].body.message.content, "等结束\n\n第二行\n\n" + off);
});

test("按 cwd 缓存请求，包括正在读取、错误和强制刷新", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  assert.equal(hub.of("collab_options").length, 0);
  store.requestCollabOptions("/a");
  store.requestCollabOptions("/b");
  store.requestCollabOptions("/a");
  hub.emit({ type: "collab_options", cwd: "/b", options: '{"executors":[]}', error: null });
  hub.emit({ type: "error", session: null, message: "无法解析消息：unknown variant `collab_options`" });
  assert.deepEqual(store.collabOptions.get("/a"), { error: "服务器版本太旧，不支持协同设置，升级 hubd 后可用" });
  assert.deepEqual(store.collabOptions.get("/b"), { executors: [] });
  store.requestCollabOptions("/a");
  store.requestCollabOptions("/b");
  store.requestCollabOptions("/b", true);
  assert.deepEqual(hub.of("collab_options").map(m => m.cwd), ["/a", "/b", "/b"]);
});

test("重读发现执行器不再支持强度和 fast，已有设置也省略这两个属性", () => {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  store.setCollab("s", setting);
  hub.emit({ type: "sessions", sessions: [sessionInfo("s", true)], mem_available_mb: null });
  const executor = { id: "codex", name: "codex", note: "", detectedAt: "", available: true, models: [],
    efforts: [], defaultEffort: null, fast: false, defaultFast: false };
  hub.emit({ type: "collab_options", cwd: "/work", options: JSON.stringify({ executors: [executor] }), error: null });
  store.sendText(store.sessions.get("s")!, "继续");
  assert.equal(hub.users()[0].body.message.content, '继续\n\n<cc-collab executor="codex" model="auto" />');
});

test("强度自动：标签写 effort=\"auto\"，显示成「强度自动」", () => {
  const auto = { enabled: true, executor: "codex", model: "auto", effort: "auto", fast: true };
  const autoTag = '<cc-collab executor="codex" model="auto" effort="auto" fast="on" />';
  assert.equal(collabTag(auto), autoTag);
  assert.equal(collabLabel(auto), "codex · 自动 · 强度自动 · fast");
  assert.deepEqual(splitCollab("做这个\n\n" + autoTag), { text: "做这个", tag: autoTag, label: "codex · 自动 · 强度自动 · fast" });
});
