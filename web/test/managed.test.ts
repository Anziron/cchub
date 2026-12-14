// 设备页里托管的显示规则：额度条、“自动派时会怎样”、暂停、账号、托管 / 手动标记、托管记录（文字、筛选、能不能撤销）。运行：node --test web/test/
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAgentList, type AgentInfo, type Change } from "../src/agents.ts";
import {
  accountText, autoVerdict, changeFilters, changeView, filterChanges, managedMark, pauseChange, pauseView, probeText, quotaView, recentChanges, talkRound, undoState,
} from "../src/managed.ts";

// 恢复时间按本地时间写：用本地时间造数据，测试不受时区影响（同 agents.test.ts）。
const NOW = new Date(2026, 11, 14, 16, 0).getTime();
const local = (h: number, m: number) => new Date(2026, 11, 14, h, m).toISOString();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** 照 `cc-agents hub list` 的样子造一个执行器，经真的解析得到 AgentInfo。 */
function agent(extra: object = {}, observed: object | null = {}): AgentInfo {
  const raw = {
    key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "gpt-6.3-astra", effort: "", efforts: ["low", "high"], notes: "", scratch: "",
    online: true, login: "已登录", billing: "subscription", locked: [], talk: true,
    models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", desc: "Most capable.", efforts: ["low", "high"], default_effort: "low", notes: "" }],
    observed: observed === null ? null : { installed: true, version: "0.177.4", login: "account", plan: "Plus", install: "npm", probed_at: ago(5), quota: null, ...observed },
    ...extra,
  };
  const parsed = parseAgentList(JSON.stringify({ version: 1, settings: { auto: true, daily_cap: 20 }, agents: [raw] }));
  assert.equal(parsed.error, null);
  return parsed.value!.agents[0]!;
}
const quota = (windows: object[], extra: object = {}) => ({ quota: { allowed: null, plan: "Plus", checked_at: ago(10), windows, ...extra } });
const win = (name: string, used: number, resets_at: string | null = local(19, 30)) => ({ name, used, minutes: 300, resets_at });

test("额度条：每个窗口一条，按用量上色（80% 起黄、用满红），写几点恢复和多久以前读的", () => {
  const v = quotaView(agent({}, quota([win("5 小时", 25), win("每周", 85), win("月度", 100, null)])), NOW);
  assert.deepEqual(v.bars.map((b) => [b.name, b.used, b.tone, b.expired]), [["5 小时", 25, "ok", false], ["每周", 85, "wait", false], ["月度", 100, "bad", false]]);
  assert.equal(v.bars[0]!.reset, "今天 19:30 恢复", "按本地时间写恢复时间");
  assert.equal(v.bars[2]!.reset, "");
  assert.equal(v.note, "");
  assert.equal(v.checked, "10 分钟前读的");
});

test("额度过了恢复时间的窗口：灰掉，写“已过恢复时间”（自动派当它清零了）", () => {
  const v = quotaView(agent({}, quota([win("5 小时", 95, ago(1))])), NOW);
  assert.deepEqual([v.bars[0]!.tone, v.bars[0]!.expired, v.bars[0]!.reset], ["muted", true, "已过恢复时间"]);
});

test("额度超过 2 小时没更新：整块灰掉，说太旧了、自动派按每天上限", () => {
  const v = quotaView(agent({}, quota([win("5 小时", 25)], { checked_at: ago(150) })), NOW);
  assert.deepEqual(v.bars.map((b) => b.tone), ["muted"]);
  assert.equal(v.tone, "muted");
  assert.match(v.note, /2 小时前读的，太旧了.*每天上限/);
});

test("额度读不到：按量计费、执行器没有额度接口、读的时候出错、还没探测过、后台说不能用", () => {
  assert.match(quotaView(agent({ billing: "metered" }, { login: "apikey" }), NOW).note, /按量计费/);
  assert.match(quotaView(agent({ exec: "cursor", key: "laptop/cursor" }, {}), NOW).note, /没有读额度的办法|读不到额度/);
  assert.equal(quotaView(agent({}, { quota_error: "需要 ChatGPT 登录" }), NOW).note, "读不到额度：需要 ChatGPT 登录");
  assert.equal(quotaView(agent({}, null), NOW).note, "还没探测过");
  const blocked = quotaView(agent({}, quota([win("5 小时", 10)], { allowed: false })), NOW);
  assert.deepEqual([blocked.tone, blocked.note], ["bad", "后台说这个账号的额度现在不能用了"]);
  for (const v of [quotaView(agent({ billing: "metered" }, { login: "apikey" }), NOW), quotaView(agent({}, null), NOW)]) assert.deepEqual(v.bars, []);
});

test("自动派时会怎样：和服务器把关同一套（停用、暂停、没登录不派；按量计费、额度到 80% 出卡片；额度够放行；读不到算每天上限）", () => {
  assert.deepEqual(autoVerdict(agent({ enabled: false }), NOW), { text: "已停用：不派", tone: "muted" });
  assert.equal(autoVerdict(agent({ pause: { kind: "login", reason: "登录失效", at: ago(30), until: null } }), NOW).text, "暂停中：不派");
  assert.equal(autoVerdict(agent({ login: "未登录" }), NOW).text, "未登录：不派");
  assert.equal(autoVerdict(agent({ billing: "metered" }, { login: "apikey" }), NOW).text, "按量计费：没点名的出审批卡片");
  const over = autoVerdict(agent({}, quota([win("5 小时", 25), win("每周", 86)])), NOW);
  assert.equal(over.tone, "wait");
  assert.equal(over.text, "「每周」用了 86%：没点名的出审批卡片，今天 19:30 恢复");
  assert.deepEqual(autoVerdict(agent({}, quota([win("5 小时", 25.4), win("每周", 79)])), NOW), { text: "按额度自动派（最多用到 80%，现在最高 79%）", tone: "ok" });
  assert.equal(autoVerdict(agent({}, quota([win("5 小时", 99, ago(1)), win("每周", 30)])), NOW).text, "按额度自动派（最多用到 80%，现在最高 30%）", "过了恢复时间的窗口不算");
  assert.match(autoVerdict(agent({}, quota([win("5 小时", 10)], { allowed: false })), NOW).text, /^额度现在不能用/);
  assert.deepEqual(autoVerdict(agent({}, quota([win("5 小时", 95)], { checked_at: ago(150) })), NOW), { text: "读不到额度：算进每天上限", tone: "muted" }, "太旧的额度当读不到");
  assert.equal(autoVerdict(agent({}, quota([])), NOW).text, "读不到额度：算进每天上限");
  assert.match(autoVerdict(agent({}, quota([win("5 小时", 95, "乱写的")])), NOW).text, /^「5 小时」用了 95%/, "恢复时间读不懂的窗口照算（和额度条一样）");
  assert.equal(autoVerdict(agent({}, null), NOW).text, "读不到额度：算进每天上限");
});

test("暂停横幅：各种暂停写什么时候恢复；只有连续失败的能马上恢复", () => {
  const failures = pauseView({ kind: "failures", reason: "连续 3 次派活失败", at: ago(10), until: local(16, 50) });
  assert.equal(failures!.title, "连续失败，暂停中");
  assert.equal(failures!.back, "今天 16:50 自动恢复");
  assert.equal(failures!.canResume, true);
  assert.deepEqual(pauseView({ kind: "login", reason: "登录失效", at: ago(10), until: null }), { title: "登录失效", back: "重新登录后自动恢复", canResume: false });
  assert.deepEqual(pauseView({ kind: "missing", reason: "找不到 codex", at: ago(10), until: null }), { title: "设备上找不到它", back: "装回来后自动恢复", canResume: false });
  assert.equal(pauseView({ kind: "exec", reason: "中枢暂停 cursor", at: ago(10), until: null })!.title, "中枢暂停了这一种");
  assert.equal(pauseView({ kind: "upgrade", reason: "正在升级", at: ago(10), until: local(18, 0) })!.back, "升级完自动恢复（最迟今天 18:00）");
  assert.equal(pauseView({ kind: "new-kind", reason: "x", at: ago(1), until: null })!.title, "暂停中");
  assert.equal(pauseView(null), null);
});

test("马上恢复要撤销的是设下这次暂停的那条托管改动", () => {
  const pause = { kind: "failures", reason: "连续 3 次派活失败", at: ago(10), until: local(16, 50) };
  const a = agent({ pause });
  const changes = [
    change({ id: "c3", path: "agents.laptop/codex.pause", old: null, new: pause, by: "managed", source: "dispatch" }),
    change({ id: "c2", path: "agents.laptop/codex.pause", old: null, new: { ...pause, at: ago(500) }, by: "managed" }),
  ];
  assert.equal(pauseChange(changes, a), "c3");
  assert.equal(pauseChange(changes.slice(1), a), null, "对不上这次暂停的不算");
  assert.equal(pauseChange(changes, agent()), null, "没暂停");
});

test("账号：账号登录写套餐，API key 写按量计费和中转，没登录、没装标红", () => {
  assert.deepEqual(accountText(agent()), { text: "账号登录 · Plus", tone: "ok" });
  assert.deepEqual(accountText(agent({ billing: "metered" }, { login: "apikey", plan: "", provider: "relay-a" })), { text: "API key · 按量计费 · 中转 relay-a", tone: "wait" });
  assert.deepEqual(accountText(agent({ billing: null }, { login: "none" })), { text: "未登录", tone: "bad" });
  assert.deepEqual(accountText(agent({ billing: null }, { installed: false })), { text: "没装", tone: "bad" });
  assert.deepEqual(accountText(agent({ billing: null, login: "没检测过" }, null)), { text: "没检测过", tone: "muted" });
  assert.equal(accountText(agent({}, { plan: "", ...quota([], { plan: "Free" }) })).text, "账号登录 · Free", "套餐也可能只在额度里");
});

test("上次探测：多久以前，或失败原因", () => {
  assert.deepEqual(probeText({ probed_at: ago(5), error: "" }, NOW), { text: "5 分钟前探测", tone: "muted" });
  assert.deepEqual(probeText({ probed_at: ago(5), error: "ssh 超时" }, NOW), { text: "上次探测失败：ssh 超时", tone: "bad" });
  assert.deepEqual(probeText({ probed_at: "", error: "" }, NOW), { text: "还没探测过", tone: "muted" });
});

test("托管 / 手动标记：默认模型、可用模型托管；手动改过的锁定、能交回托管；版本只管 npm 装的 codex", () => {
  assert.deepEqual(managedMark(agent(), "model"), { managed: true, label: "托管", hint: "跟官方推荐的默认模型，接中转的只换成中转有的", unlock: false });
  assert.deepEqual(managedMark(agent(), "models"), { managed: true, label: "托管", hint: "按官方模型清单同步，6 小时一次", unlock: false });
  assert.deepEqual(managedMark(agent({ locked: ["model"] }), "model"), { managed: false, label: "手动改过", hint: "托管不再动它；交回托管后按官方推荐的默认", unlock: true });
  assert.deepEqual(managedMark(agent({ version: "0.177.4" }), "version"), { managed: true, label: "托管", hint: "新版本发布满 1 天、设备上没在用时自动升级", unlock: false });
  assert.deepEqual(managedMark(agent({ version: "0.169.1", locked: ["version"] }), "version"), { managed: false, label: "固定在 0.169.1", hint: "托管不再升级；交回托管后接着自动升", unlock: true });
  assert.equal(managedMark(agent({}, { install: "" }), "version"), null, "不是 npm 装的不升级");
  assert.equal(managedMark(agent({ key: "server/antigravity", device: "server", exec: "antigravity" }, { install: "" }), "version"), null);
});

function change(extra: Partial<Change>): Change {
  return { id: "c1", at: ago(30), path: "agents.laptop/codex.model", old: "", new: "", by: "managed", source: "", reason: "", undo: "", ...extra };
}

test("托管记录的一行：哪个执行器的哪一项、从什么改成什么、谁改的", () => {
  assert.deepEqual(changeView(change({ old: "gpt-6.2-sol", new: "gpt-6.3-astra" })), { agent: "laptop/codex", what: "默认模型", text: "gpt-6.2-sol → gpt-6.3-astra", by: "托管" });
  assert.equal(changeView(change({ old: "gpt-6.2-sol", new: "" })).text, "gpt-6.2-sol → 设备上的默认");
  assert.equal(changeView(change({ path: "agents.laptop/codex.enabled", old: true, new: false, by: "ui" })).text, "启用 → 停用");
  assert.equal(changeView(change({ path: "agents.laptop/codex.enabled", by: "ui" })).by, "你（cchub）");
  assert.equal(changeView(change({ path: "agents.laptop/codex.version", old: "0.169.1", new: "0.177.4" })).text, "0.169.1 → 0.177.4");
  const models = changeView(change({ path: "agents.laptop/codex.models", old: [{ id: "a" }, { id: "b" }], new: [{ id: "b" }, { id: "c" }, { id: "d" }] }));
  assert.deepEqual([models.what, models.text], ["可用模型", "新增 c、d；去掉 a"]);
  assert.equal(changeView(change({ path: "agents.laptop/codex.models", old: [{ id: "a", desc: "x" }], new: [{ id: "a", desc: "y" }] })).text, "模型说明有更新");
  assert.equal(changeView(change({ path: "agents.laptop/codex.pause", old: null, new: { kind: "login", reason: "r", at: "t", until: null } })).text, "暂停");
  assert.equal(changeView(change({ path: "agents.laptop/codex.pause", old: { kind: "login" }, new: null })).text, "恢复");
  assert.equal(changeView(change({ path: "agents.laptop/codex.locked", old: ["enabled", "version"], new: ["enabled"], by: "cli" })).text, "交回托管：版本");
  assert.equal(changeView(change({ path: "agents.laptop/codex.locked", old: [], new: ["model"], by: "cli" })).text, "锁定：默认模型");
  assert.equal(changeView(change({ path: "agents.laptop/codex.notes", old: "", new: "适合只读调查".repeat(5), by: "ui" })).text, "（空） → 「适合只读调查适合只读调查适合只读调查适合…」");
  assert.deepEqual(changeView(change({ path: "agents.laptop/codex", old: null, new: "added", by: "cli" })), { agent: "laptop/codex", what: "登记", text: "登记了", by: "命令行" });
  assert.deepEqual(changeView(change({ path: "agents", old: null, new: { synced: ["laptop/codex", "desktop/codex"] }, by: "cli" })), { agent: "", what: "登记表", text: "同步：laptop/codex、desktop/codex", by: "命令行" });
  assert.deepEqual(changeView(change({ path: "settings.daily_cap", old: 20, new: 30, by: "ui" })), { agent: "", what: "每天上限", text: "20 → 30", by: "你（cchub）" });
  assert.equal(changeView(change({ path: "settings.auto", old: false, new: true, by: "ui" })).text, "关 → 开");
  assert.equal(changeView(change({ path: "agents.laptop/codex.version", by: "device" })).by, "设备上换的");
});

test("托管记录能不能撤销：只有托管做的、有编号的；撤过的标已撤销；那一项之后又变了不让撤", () => {
  const a = agent({ model: "gpt-6.3-astra", version: "0.177.4", models: [{ id: "x", notes: "" }, { id: "y", notes: "" }] });
  const modelChange = change({ id: "c5", old: "gpt-6.2-sol", new: "gpt-6.3-astra" });
  assert.equal(undoState(modelChange, [modelChange], [a]), "ok");
  assert.equal(undoState({ ...modelChange, new: "gpt-6.2-sol" }, [], [a]), "changed");
  assert.equal(undoState(modelChange, [change({ id: "c6", undo: "c5", by: "ui" }), modelChange], [a]), "undone");
  assert.equal(undoState({ ...modelChange, by: "ui" }, [], [a]), null);
  assert.equal(undoState({ ...modelChange, id: "" }, [], [a]), null, "早期没有编号的");
  assert.equal(undoState(change({ path: "agents", by: "managed" }), [], [a]), null);
  assert.equal(undoState(modelChange, [], []), "changed", "执行器没了");
  assert.equal(undoState(modelChange, [], null), null, "登记表还没读到：先不说能不能撤");
  const back = change({ id: "c7", old: "gpt-6.3-astra", new: "gpt-6.2-sol" });
  const again = change({ id: "c8", old: "gpt-6.2-sol", new: "gpt-6.3-astra" });
  assert.equal(undoState(modelChange, [again, back, modelChange], [a]), "changed", "同一项后来又改过（哪怕又改回同一个值）：只有最新那条能撤");
  assert.equal(undoState(again, [again, back, modelChange], [a]), "ok");
  const locked = change({ path: "agents.laptop/codex.locked", old: [], new: ["model"] });
  assert.equal(undoState(locked, [], [agent({ locked: ["model"] })]), "ok", "列表、对象按内容比");
  const models = change({ path: "agents.laptop/codex.models", new: [{ id: "x", desc: "官方说明", efforts: ["low"], default_effort: "low" }, { id: "y" }] });
  assert.equal(undoState(models, [], [a]), "ok", "模型清单按型号比（界面上没有官方的全部字段）");
  assert.equal(undoState({ ...models, new: [{ id: "x" }] }, [], [a]), "changed");
  const pause = { kind: "failures", reason: "r", at: ago(10), until: local(16, 50) };
  assert.equal(undoState(change({ path: "agents.laptop/codex.pause", new: pause }), [], [agent({ pause })]), "ok");
  assert.equal(undoState(change({ path: "agents.laptop/codex.pause", new: pause }), [], [agent()]), "changed", "已经恢复了");
  const login = { kind: "login", reason: "登录失效", at: ago(10), until: null };
  assert.equal(undoState(change({ path: "agents.laptop/codex.pause", new: login }), [], [agent({ pause: login })]), null, "探测定的暂停（登录失效、找不到、中枢暂停）撤了下一趟还会再停，不给撤");
  assert.equal(undoState(change({ path: "agents.laptop/codex.version", old: "0.169.1", new: "0.177.4" }), [], [a]), "ok");
});

test("托管记录的筛选（全部 / 托管 / 手动，没有的不列）和某个执行器最近的改动", () => {
  const changes = [
    change({ id: "a", by: "managed" }), change({ id: "b", by: "ui", path: "agents.desktop/codex.enabled" }), change({ id: "c", by: "cli", path: "agents.laptop/codex" }),
    change({ id: "d", by: "device", path: "agents.laptop/codex.version" }), change({ id: "e", by: "ui", path: "settings.auto" }),
  ];
  assert.deepEqual(changeFilters(changes), [{ key: "all", label: "全部", count: 5 }, { key: "managed", label: "托管", count: 1 }, { key: "manual", label: "手动", count: 4 }]);
  assert.deepEqual(filterChanges(changes, "manual").map((c) => c.id), ["b", "c", "d", "e"]);
  assert.deepEqual(changeFilters([change({ by: "ui" })]).map((f) => f.key), ["all", "manual"]);
  assert.deepEqual(recentChanges(changes, "laptop/codex").map((c) => c.id), ["a", "c", "d"]);
  assert.deepEqual(recentChanges(changes, "laptop/codex", 2).map((c) => c.id), ["a", "c"]);
});

test("讨论记录在哪一轮：按回答里的派活编号找；还没答完的按编号里的轮数认", () => {
  const answer = { agent: "laptop/codex", record: "t-20261214-071751-ad79e6-1-1", status: "done", model: "", effort: "", text: "a", error: "", duration_s: 3, at: "" };
  const talk = {
    id: "t-20261214-071751-ad79e6", session: "s1",
    rounds: [
      { round: 1, at: "", question: "第一轮", agents: ["laptop/codex"], answers: [answer] },
      { round: 2, at: "", question: "追问", agents: ["laptop/codex", "laptop/grok"], answers: [] },
    ],
  };
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-1-1")!.question, "第一轮");
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-2-2")!.question, "追问", "还没答完");
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-3-1"), null, "没有这一轮");
  assert.equal(talkRound(talk, "20261214-091755-8004f1"), null, "不是这场讨论的");
});
