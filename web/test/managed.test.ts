// 设备页里托管的显示规则：额度条、“自动派时会怎样”、暂停、账号、托管 / 手动标记、托管记录（文字、筛选、能不能撤销）。运行：node --test web/test/
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAgentList, type AgentInfo, type Change } from "../src/agents.ts";
import {
  byText, changeAgent, changeFilters, changeSentence, filterChanges, managedMark, pauseChange, pauseView, probeText, quotaView, talkRound, undoPreview, undoState,
} from "../src/managed.ts";

// 恢复时间按本地时间写：用本地时间造数据，测试不受时区影响（同 agents.test.ts）。
const NOW = new Date(2026, 11, 14, 16, 0).getTime();
const local = (h: number, m: number) => new Date(2026, 11, 14, h, m).toISOString();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** 照 `cc-agents hub list` 的样子造一个执行器，经真的解析得到 AgentInfo。 */
function agent(extra: object = {}, observed: object | null = {}): AgentInfo {
  const raw = {
    key: "laptop/chatgpt", device: "laptop", exec: "chatgpt", enabled: true, model: "gpt-6.3-astra", effort: "", efforts: ["low", "high"], notes: "", scratch: "",
    online: true, login: "已登录", billing: "subscription", locked: [], talk: true,
    models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", desc: "Most capable.", efforts: ["low", "high"], default_effort: "low", notes: "" }],
    observed: observed === null ? null : { installed: true, version: "0.177.4", login: "account", plan: "Plus", install: "npm", probed_at: ago(5), quota: null, ...observed },
    ...extra,
  };
  // 权限档、公司项目、接不接派活照服务器（cc-agents 的 tier_of、company_of、takes_work）给的样子写，写明了的照写的
  const access = { tier: "write", company: raw.exec === "chatgpt", works: raw.device === "server" || raw.exec === "chatgpt" };
  const parsed = parseAgentList(JSON.stringify({ version: 1, settings: { auto: true }, agents: [{ ...access, ...raw }] }));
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
  assert.equal(quotaView(agent({ exec: "qwen", key: "laptop/qwen" }, {}), NOW).note, "读不到额度");
  assert.equal(quotaView(agent({}, { quota_error: "需要 ChatGPT 登录" }), NOW).note, "读不到额度：需要 ChatGPT 登录");
  assert.equal(quotaView(agent({}, null), NOW).note, "还没探测过");
  const blocked = quotaView(agent({}, quota([win("5 小时", 10)], { allowed: false })), NOW);
  assert.deepEqual([blocked.tone, blocked.note], ["bad", "后台说这个账号的额度现在不能用了"]);
  for (const v of [quotaView(agent({ billing: "metered" }, { login: "apikey" }), NOW), quotaView(agent({}, null), NOW)]) assert.deepEqual(v.bars, []);
});

test("暂停横幅：各种暂停写什么时候恢复；只有连续失败的能马上恢复", () => {
  const failures = pauseView({ kind: "failures", reason: "连续 3 次派活失败", at: ago(10), until: local(16, 50) }, NOW);
  assert.equal(failures!.title, "连续失败，暂停中");
  assert.equal(failures!.back, "今天 16:50 自动恢复");
  assert.equal(failures!.canResume, true);
  assert.deepEqual(pauseView({ kind: "login", reason: "登录失效", at: ago(10), until: null }, NOW), { title: "登录失效", back: "重新登录后自动恢复", canResume: false });
  assert.deepEqual(pauseView({ kind: "missing", reason: "找不到 ChatGPT", at: ago(10), until: null }, NOW), { title: "设备上找不到它", back: "装回来后自动恢复", canResume: false });
  assert.equal(pauseView({ kind: "exec", reason: "中枢暂停 cursor", at: ago(10), until: null }, NOW)!.title, "暂停中", "中枢暂停一种执行器 12-15 随 cursor 去掉了，旧数据当普通暂停");
  assert.equal(pauseView({ kind: "upgrade", reason: "正在升级", at: ago(10), until: local(18, 0) }, NOW)!.back, "升级完自动恢复（最迟今天 18:00）");
  assert.equal(pauseView({ kind: "new-kind", reason: "x", at: ago(1), until: null }, NOW)!.title, "暂停中");
  assert.equal(pauseView(null, NOW), null);
});

test("马上恢复要撤销的是设下这次暂停的那条托管改动", () => {
  const pause = { kind: "failures", reason: "连续 3 次派活失败", at: ago(10), until: local(16, 50) };
  const a = agent({ pause });
  const changes = [
    change({ id: "c3", path: "agents.laptop/chatgpt.pause", old: null, new: pause, by: "managed", source: "dispatch" }),
    change({ id: "c2", path: "agents.laptop/chatgpt.pause", old: null, new: { ...pause, at: ago(500) }, by: "managed" }),
  ];
  assert.equal(pauseChange(changes, a), "c3");
  assert.equal(pauseChange(changes.slice(1), a), null, "对不上这次暂停的不算");
  assert.equal(pauseChange(changes, agent()), null, "没暂停");
});

test("上次检查（跟在“上次检查”后面）：多久以前，或失败原因", () => {
  assert.deepEqual(probeText({ probed_at: ago(5), error: "" }, NOW), { text: "5 分钟前", tone: "muted" });
  assert.deepEqual(probeText({ probed_at: ago(5), error: "ssh 超时" }, NOW), { text: "失败：ssh 超时", tone: "bad" });
  assert.deepEqual(probeText({ probed_at: "", error: "" }, NOW), { text: "还没检查过", tone: "muted" });
});

test("托管 / 手动标记：可用模型托管；手动改过的锁定、能交回托管；版本只管 npm 装的 ChatGPT", () => {
  assert.deepEqual(managedMark(agent(), "models"), { managed: true, label: "托管", hint: "按官方模型清单同步，6 小时一次", unlock: false });
  assert.deepEqual(managedMark(agent({ locked: ["models"] }), "models"), { managed: false, label: "手动改过", hint: "托管不再同步；交回托管后按官方清单", unlock: true });
  assert.deepEqual(managedMark(agent({ version: "0.177.4" }), "version"), { managed: true, label: "托管", hint: "新版本发布满 1 天、设备上没在用时自动升级", unlock: false });
  assert.deepEqual(managedMark(agent({ version: "0.169.1", locked: ["version"] }), "version"), { managed: false, label: "固定在 0.169.1", hint: "托管不再升级；交回托管后接着自动升", unlock: true });
  assert.equal(managedMark(agent({}, { install: "" }), "version"), null, "不是 npm 装的不升级");
  assert.equal(managedMark(agent({ key: "server/antigravity", device: "server", exec: "antigravity" }, { install: "" }), "version"), null);
});

function change(extra: Partial<Change>): Change {
  return { id: "c1", at: ago(30), path: "agents.laptop/chatgpt.model", old: "", new: "", by: "managed", source: "", reason: "", undo: "", revert: "", session: "", why: "", ...extra };
}

test("托管记录一行一句：谁把哪个智能体的哪一项改成了什么；智能体自己的记录里不写是谁的", () => {
  const cases: [Partial<Change>, string][] = [
    [{ old: "gpt-6.2-sol", new: "gpt-6.3-astra" }, "托管把 laptop 的 ChatGPT 的默认模型换成 gpt-6.3-astra"],
    [{ old: "gpt-6.2-sol", new: "", by: "ui" }, "你把 laptop 的 ChatGPT 的默认模型换成设备上的默认"],
    [{ old: "gpt-6.3-astra", new: "gpt-6.2-sol", by: "ui", undo: "c0" }, "你把 laptop 的 ChatGPT 的默认模型换成 gpt-6.2-sol（撤销托管的改动）"],
    [{ path: "agents.laptop/chatgpt.effort", old: "", new: "high", by: "ui" }, "你把 laptop 的 ChatGPT 的思考深度换成 high"],
    [{ path: "agents.laptop/chatgpt.effort", old: "high", new: "", by: "ui" }, "你把 laptop 的 ChatGPT 的思考深度换成默认"],
    [{ path: "agents.laptop/chatgpt.enabled", old: true, new: false, by: "ui" }, "你停用了 laptop 的 ChatGPT"],
    [{ path: "agents.laptop/chatgpt.enabled", old: false, new: true, by: "cli" }, "命令行启用了 laptop 的 ChatGPT"],
    [{ path: "agents.laptop/chatgpt.notes", old: "", new: "适合只读调查", by: "ui" }, "你改了 laptop 的 ChatGPT 的备注"],
    [{ path: "agents.laptop/chatgpt.models", old: [{ id: "a" }, { id: "b" }], new: [{ id: "b" }, { id: "c" }, { id: "d" }] }, "托管同步了 laptop 的 ChatGPT 的可用模型：新增 c、d，去掉 a"],
    [{ path: "agents.laptop/chatgpt.models", old: [{ id: "a", desc: "x" }], new: [{ id: "a", desc: "y" }] }, "托管同步了 laptop 的 ChatGPT 的可用模型：说明有更新"],
    [{ path: "agents.laptop/chatgpt.version", old: "0.169.1", new: "0.177.4" }, "托管把 laptop 的 ChatGPT 升到 0.177.4"],
    [{ path: "agents.laptop/chatgpt.version", old: "0.177.4", new: "0.169.1", by: "ui", undo: "c0" }, "你把 laptop 的 ChatGPT 装回 0.169.1（撤销升级）"],
    [{ path: "agents.laptop/chatgpt.version", old: "0.177.4", new: "0.180.0", by: "device" }, "设备上把 laptop 的 ChatGPT 的版本换成 0.180.0"],
    [{ path: "agents.laptop/chatgpt.pause", old: null, new: { kind: "login", reason: "r", at: "t", until: null } }, "托管暂停了 laptop 的 ChatGPT"],
    [{ path: "agents.laptop/chatgpt.pause", old: { kind: "login" }, new: null }, "托管恢复了 laptop 的 ChatGPT"],
    [{ path: "agents.laptop/chatgpt.pause", old: { kind: "failures" }, new: null, by: "ui", undo: "c0" }, "你撤销了暂停，laptop 的 ChatGPT 马上恢复"],
    [{ path: "agents.laptop/chatgpt.locked", old: ["enabled", "version"], new: ["enabled"], by: "ui" }, "你把 laptop 的 ChatGPT 的版本交回托管"],
    [{ path: "agents.laptop/chatgpt.locked", old: [], new: ["model"], by: "cli" }, "命令行锁定了 laptop 的 ChatGPT 的默认模型"],
    [{ path: "agents.laptop/chatgpt.locked", old: ["effort", "version"], new: ["version"], by: "ui" }, "你把 laptop 的 ChatGPT 的思考深度交给 Claude 自己选"],
    [{ path: "agents.laptop/chatgpt", old: null, new: "added", by: "managed" }, "托管登记了 laptop 的 ChatGPT"],
    [{ path: "agents.desktop/cursor", old: "registered", new: "removed", by: "cli" }, "命令行从登记表删掉了 desktop 的 cursor"],
    [{ path: "agents", old: null, new: { synced: ["laptop/chatgpt", "desktop/chatgpt"] }, by: "cli" }, "命令行同步了登记表：laptop/chatgpt、desktop/chatgpt"],
    [{ path: "settings.daily_cap", old: 20, new: 30, by: "ui" }, "你把每天上限从 20 改成 30"],
    [{ path: "settings.auto", old: false, new: true, by: "ui" }, "你把新对话的「协同」默认改成开"],
    [{ path: "settings.auto", old: true, new: false, by: "ui" }, "你把新对话的「协同」默认改成关"],
    [{ path: "agents.server/antigravity.model", old: "", new: "gemini-4-neon-high", by: "weird" }, "不知道谁把服务器的 Antigravity 的默认模型换成 gemini-4-neon-high"],
    [{ path: "agents.server/antigravity.tier", old: "write", new: "read", by: "ui" }, "你把服务器的 Antigravity 的权限改成只读"],
    [{ path: "agents.server/antigravity.company", old: false, new: true, by: "ui" }, "你给服务器的 Antigravity 放行了公司项目"],
    [{ path: "agents.laptop/chatgpt.company", old: true, new: false, by: "cli" }, "命令行不再给 laptop 的 ChatGPT 放行公司项目"],
    // 12-22 智能体页：在它的专属对话里改的（带 session）是 Claude 照你说的改的；安装时写的不算谁改的
    [{ path: "agents.laptop/chatgpt.tier", old: "write", new: "read", by: "cli", session: "ag_laptop_chatgpt_mjgv8jk0" }, "Claude 把 laptop 的 ChatGPT 的权限改成只读"],
    [{ path: "agents.laptop/chatgpt.tier", old: "read", new: "write", by: "cli", session: "ag_laptop_chatgpt_mjgv8jk0", revert: "c0" }, "Claude 把 laptop 的 ChatGPT 的权限改成可改（改回上一次的）"],
    [{ path: "agents.laptop/chatgpt.memory", old: null, new: "大活先拆开再派", by: "cli", session: "s1" }, "Claude 让 laptop 的 ChatGPT 记住：大活先拆开再派"],
    [{ path: "agents.laptop/chatgpt.memory", old: "大活先拆开再派", new: null, by: "cli", session: "s1" }, "Claude 让 laptop 的 ChatGPT 忘掉：大活先拆开再派"],
    [{ path: "agents.laptop/chatgpt.memory", old: ["a", "b"], new: ["a"], by: "cli" }, "命令行整理了 laptop 的 ChatGPT 的记忆"],
    [{ path: "agents.server/grok.about", old: null, new: "查最新消息", by: "cli", session: "s1" }, "Claude 把服务器的 Grok 的介绍改成：擅长查最新消息"],
    [{ path: "agents.server/grok.about", old: "查最新消息", new: null, by: "cli", session: "s1", revert: "c0" }, "Claude 把服务器的 Grok 的介绍换回默认的（改回上一次的）"],
    [{ path: "agents.server/grok.problem", old: null, new: "没请示就执行了命令", by: "setup" }, "安装时服务器的 Grok 自检没过：没请示就执行了命令"],
    [{ path: "agents.server/grok.problem", old: "没请示就执行了命令", new: "", by: "setup" }, "安装时服务器的 Grok 自检过了"],
  ];
  for (const [c, text] of cases) assert.equal(changeSentence(change(c)), text);
  assert.equal(changeSentence(change({ old: "gpt-6.2-sol", new: "gpt-6.3-astra" }), false), "托管把默认模型换成 gpt-6.3-astra");
  assert.equal(changeSentence(change({ path: "agents.laptop/chatgpt.pause", old: null, new: { kind: "login" } }), false), "托管暂停了它");
});

test("撤销确认框：撤的是哪一项，当前是什么、撤了回到什么，撤了以后会怎样", () => {
  assert.deepEqual(undoPreview(change({ old: "gpt-6-terra", new: "gpt-6.1-sol" })), {
    what: "laptop 的 ChatGPT · 默认模型", now: "gpt-6.1-sol", back: "gpt-6-terra", note: "撤销后这一项改成手动，托管不再动它；以后能交回托管。",
  });
  assert.deepEqual(undoPreview(change({ old: "gpt-6-terra", new: "" })).now, "设备上的默认");
  const version = undoPreview(change({ path: "agents.laptop/chatgpt.version", old: "0.169.1", new: "0.177.4" }));
  assert.deepEqual([version.what, version.now, version.back], ["laptop 的 ChatGPT · 版本", "0.177.4", "0.169.1"]);
  assert.match(version.note, /设备空闲时装回 0\.169\.1，之后固定在这个版本/);
  const pause = undoPreview(change({ path: "agents.laptop/chatgpt.pause", old: null, new: { kind: "failures", reason: "连续 3 次派活失败", at: "t", until: null } }));
  assert.deepEqual([pause.what, pause.now, pause.back, pause.note], ["laptop 的 ChatGPT · 暂停", "暂停中：连续 3 次派活失败", "不暂停", "马上恢复派活。"]);
  const models = undoPreview(change({ path: "agents.laptop/chatgpt.models", old: [{ id: "a" }, { id: "b" }], new: [{ id: "b" }, { id: "c" }] }));
  assert.deepEqual([models.now, models.back], ["b、c", "a、b"]);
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
  const locked = change({ path: "agents.laptop/chatgpt.locked", old: [], new: ["model"] });
  assert.equal(undoState(locked, [], [agent({ locked: ["model"] })]), "ok", "列表、对象按内容比");
  const models = change({ path: "agents.laptop/chatgpt.models", new: [{ id: "x", desc: "官方说明", efforts: ["low"], default_effort: "low" }, { id: "y" }] });
  assert.equal(undoState(models, [], [a]), "ok", "模型清单按型号比（界面上没有官方的全部字段）");
  assert.equal(undoState({ ...models, new: [{ id: "x" }] }, [], [a]), "changed");
  const pause = { kind: "failures", reason: "r", at: ago(10), until: local(16, 50) };
  assert.equal(undoState(change({ path: "agents.laptop/chatgpt.pause", new: pause }), [], [agent({ pause })]), "ok");
  assert.equal(undoState(change({ path: "agents.laptop/chatgpt.pause", new: pause }), [], [agent()]), "changed", "已经恢复了");
  const login = { kind: "login", reason: "登录失效", at: ago(10), until: null };
  assert.equal(undoState(change({ path: "agents.laptop/chatgpt.pause", new: login }), [], [agent({ pause: login })]), null, "探测定的暂停（登录失效、找不到）撤了下一趟还会再停，不给撤");
  assert.equal(undoState(change({ path: "agents.laptop/chatgpt.version", old: "0.169.1", new: "0.177.4" }), [], [a]), "ok");
});

test("托管记录的筛选（全部 / 托管 / 手动，没有的不列）、改的是哪个智能体、谁改的", () => {
  const changes = [
    change({ id: "a", by: "managed" }), change({ id: "b", by: "ui", path: "agents.desktop/chatgpt.enabled" }), change({ id: "c", by: "cli", path: "agents.laptop/chatgpt" }),
    change({ id: "d", by: "device", path: "agents.laptop/chatgpt.version" }), change({ id: "e", by: "ui", path: "settings.auto" }),
  ];
  assert.deepEqual(changeFilters(changes), [{ key: "all", label: "全部", count: 5 }, { key: "managed", label: "托管", count: 1 }, { key: "manual", label: "手动", count: 4 }]);
  assert.deepEqual(filterChanges(changes, "manual").map((c) => c.id), ["b", "c", "d", "e"]);
  assert.deepEqual(changeFilters([change({ by: "ui" })]).map((f) => f.key), ["all", "manual"]);
  assert.deepEqual(changes.map(changeAgent), ["laptop/chatgpt", "desktop/chatgpt", "laptop/chatgpt", "laptop/chatgpt", ""]);
  assert.deepEqual([byText(change({ by: "ui" })), byText(change({ by: "cli", session: "s1" })), byText(change({ by: "setup" }))], ["你（cchub）", "Claude（照你在对话里说的）", "安装时写的"]);
});

test("讨论记录在哪一轮：按回答里的派活编号找；还没答完的按编号里的轮数认", () => {
  const answer = { agent: "laptop/chatgpt", record: "t-20261214-071751-ad79e6-1-1", status: "done", model: "", effort: "", text: "a", error: "", duration_s: 3, at: "" };
  const talk = {
    id: "t-20261214-071751-ad79e6", session: "s1",
    rounds: [
      { round: 1, at: "", question: "第一轮", agents: ["laptop/chatgpt"], answers: [answer] },
      { round: 2, at: "", question: "追问", agents: ["laptop/chatgpt", "laptop/grok"], answers: [] },
    ],
  };
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-1-1")!.question, "第一轮");
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-2-2")!.question, "追问", "还没答完");
  assert.equal(talkRound(talk, "t-20261214-071751-ad79e6-3-1"), null, "没有这一轮");
  assert.equal(talkRound(talk, "20261214-091755-8004f1"), null, "不是这场讨论的");
});
