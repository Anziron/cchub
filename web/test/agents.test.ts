// 设备 / 智能体配置页的纯逻辑：各操作 JSON 的解析和校验、显示文字、按设备分组、校验输入、组请求体。运行：node --test web/test/
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentFilters, agentFlags, agentName, agentPath, agentText, clockText, costText, dayGroups, durationText, expiryText, filterRecords, groupByDevice, recordFilters, isAgentsUnsupported, onlineView, originText,
  parseAgentList, parseChanges, parseLog, parseParticipants, parseQueue, parseSessionReply, parseTalk, participantsBody, pinned, reviewText, sessionSetBody, setBody, settingPath,
  statusText, statusTone, taskTitle, talkBody, undoBody, unlockBody, validSel, VERSION_MISMATCH, whenText, agoText, deviceName, agentBrand, type AgentInfo,
  parseApprovals, parseDecide, decideBody, refOf, setServerNames,
} from "../src/agents.ts";

const agent = (extra: object = {}) => ({
  key: "laptop/chatgpt", device: "laptop", exec: "chatgpt", enabled: true, model: "", effort: "", efforts: ["low", "high"],
  models: [{ id: "gpt-6.1-sol", notes: "复杂任务的默认选择" }], notes: "手写的说明", scratch: "", online: true, login: "已登录",
  tier: "write", company: true, works: true,
  stats: { total: 3, done: 2, failed: 1, review_pass: 1, review_fail: 0 }, ...extra,
});
const list = (extra: object = {}) => JSON.stringify({ version: 1, settings: { auto: false, tz: "Asia/Shanghai", gate_model: "haiku" }, agents: [agent()], ...extra });
const info = (extra: Partial<AgentInfo> = {}) => parseAgentList(list({ agents: [agent(extra)] })).value!.agents[0]!;

test("登记表：字段都读出来，缺的可选字段补默认值", () => {
  const { value, error } = parseAgentList(list());
  assert.equal(error, null);
  assert.equal(value!.settings.broken, undefined);
  const a = value!.agents[0]!;
  assert.deepEqual([a.key, a.online, a.login, a.stats.review_pass], ["laptop/chatgpt", true, "已登录", 1]);
  const bare = parseAgentList(JSON.stringify({ version: 1, settings: { auto: true }, agents: [{ key: "d/x", device: "d", exec: "x", enabled: false, tier: "read", company: false, works: false }] }));
  assert.equal(bare.error, null);
  assert.deepEqual([bare.value!.agents[0]!.online, bare.value!.agents[0]!.model, bare.value!.agents[0]!.login, bare.value!.agents[0]!.stats.total], [null, "", "没检测过", 0]);
  assert.equal(parseAgentList(list({ settings: { auto: false, broken: "文件坏了" } })).value!.settings.broken, "文件坏了");
});

test("智能体页的字段（12-22）：擅长、直接做 / 先问你 / 不做、记忆、调整、自检原因照服务器给的读；旧服务器没给的 can 是 null（页面只显示头像区）", () => {
  const a = info({
    about: "改代码", problem: "一句话都没答",
    can: [{ key: "go", items: [{ text: "看项目", note: "只看你让它做的那个项目" }] }, { key: "ask", items: [] }, { key: "no", items: [{ text: "提交代码" }] }],
    memory: [{ text: "先给方案", at: "2026-12-22T08:00:00Z", from: "user" }, { text: "测试先起数据库", from: "review" }],
    adjusted: [{ field: "tier", text: "项目只能看，不能改", was: "可以改代码", at: "2026-12-22T08:00:00Z" }],
  } as object);
  assert.deepEqual([a.about, a.problem], ["改代码", "一句话都没答"]);
  assert.deepEqual(a.can, { go: [{ text: "看项目", note: "只看你让它做的那个项目" }], ask: [], no: [{ text: "提交代码", note: "" }] });
  assert.deepEqual(a.memory.map((m) => [m.text, m.from]), [["先给方案", "user"], ["测试先起数据库", "review"]]);
  assert.deepEqual(a.adjusted, [{ text: "项目只能看，不能改", was: "可以改代码" }]);
  const old = info();
  assert.deepEqual([old.about, old.can, old.memory, old.adjusted, old.problem], ["", null, [], [], ""]);
  assert.match(parseAgentList(list({ agents: [agent({ memory: [{ at: "x" }] })] })).error!, /记忆的 text 不是字符串/);
});

test("固定的模型、思考深度：锁定了才算你固定的；没锁定是 Claude 每次自己选，登记表里剩下的值不算", () => {
  assert.equal(pinned(info({ model: "gpt-6.1-sol", locked: ["enabled"] }), "model"), "");
  assert.equal(pinned(info({ model: "gpt-6.1-sol", locked: ["model"] }), "model"), "gpt-6.1-sol");
  assert.equal(pinned(info({ effort: "high", locked: ["effort"] }), "effort"), "high");
});

test("每天上限 12-17 起删了：服务器还给 daily_cap、used_today 时照样读得出，界面不用它们", () => {
  const { value, error } = parseAgentList(list({ settings: { auto: true, daily_cap: 20 }, used_today: 3 }));
  assert.equal(error, null);
  assert.deepEqual(["daily_cap" in value!.settings, "used_today" in value!], [false, false]);
});

test("解析不抛异常：版本不对、不是 JSON、字段类型不对都返回错误文字", () => {
  assert.equal(parseAgentList(list({ version: 2 })).error, VERSION_MISMATCH);
  assert.equal(parseLog(JSON.stringify({ records: [] })).error, VERSION_MISMATCH);
  assert.match(parseAgentList("不是 JSON").error!, /不是 JSON/);
  assert.match(parseAgentList("[]").error!, /格式不对/);
  assert.match(parseAgentList(list({ settings: { auto: "yes" } })).error!, /auto 不是布尔值/);
  assert.match(parseAgentList(list({ agents: [agent({ enabled: 1 })] })).error!, /laptop\/chatgpt的 enabled 不是布尔值/);
  assert.match(parseAgentList(list({ agents: [agent({ online: "yes" })] })).error!, /online/);
  assert.match(parseAgentList(list({ agents: [agent({ models: [{ notes: "x" }] })] })).error!, /id 不是字符串/);
  assert.match(parseAgentList(list({ agents: "x" })).error!, /agents 不是列表/);
});

test("派活记录：除 id、agent、at 外的字段都可以没有", () => {
  const text = JSON.stringify({ version: 1, records: [{ id: "a", agent: "laptop/chatgpt", at: "2026-12-12T09:17:55Z" }, { id: "b", agent: "x", at: "t", status: "done", duration_s: 41, cost_usd: 0.12, queued: true, review: "pass" }] });
  const { value, error } = parseLog(text);
  assert.equal(error, null);
  assert.equal(value![0]!.status, undefined);
  assert.deepEqual([value![1]!.duration_s, value![1]!.cost_usd, value![1]!.queued], [41, 0.12, true]);
  assert.match(parseLog(JSON.stringify({ version: 1, records: [{ id: "a", agent: "x" }] })).error!, /at 不是字符串/);
  assert.match(parseLog(JSON.stringify({ version: 1, records: [{ id: "a", agent: "x", at: "t", duration_s: "41" }] })).error!, /duration_s 不是数字/);
});

test("排队的活和对话里的指定", () => {
  const q = parseQueue(JSON.stringify({ version: 1, items: [{ id: "q1", agent: "desktop/chatgpt", title: "统计覆盖率", online: false, expired: false }] }));
  assert.equal(q.value![0]!.online, false);
  assert.match(parseQueue(JSON.stringify({ version: 1, items: [{ agent: "x" }] })).error!, /id/);
});

test("对话的「协同」限制：新格式 collab 优先；只有旧格式 value 的（旧 cc-agents）读成只用某一个，没有就是自动", () => {
  const reply = (extra: object) => parseSessionReply(JSON.stringify({ version: 1, session: "s1", ...extra }));
  assert.deepEqual(reply({ value: null, collab: { mode: "none" } }).value, { session: "s1", collab: { mode: "none" } });
  assert.deepEqual(reply({ value: { exec: "chatgpt", model: "", effort: "", fast: false }, collab: { mode: "only", agent: "laptop/chatgpt" } }).value!.collab, { mode: "only", agent: "laptop/chatgpt", model: "", effort: "" });
  assert.deepEqual(reply({ value: { exec: "chatgpt", model: "gpt-6.1-sol", effort: "high", fast: true } }).value!.collab, { mode: "only", agent: "chatgpt", model: "gpt-6.1-sol", effort: "high" });
  assert.deepEqual(reply({ value: null }).value!.collab, { mode: "auto" });
  assert.deepEqual(reply({ value: null, collab: { mode: "auto" } }).value!.collab, { mode: "auto" });
  assert.match(reply({ collab: { mode: "maybe" } }).error!, /mode/);
  assert.match(reply({ collab: { mode: "only" } }).error!, /agent/);
  assert.match(parseSessionReply(JSON.stringify({ version: 1, value: null })).error!, /session/);
});

test("参与者：每个参与过的智能体一行（最新那条的状态、任务、类型，共几次，讨论编号），连同「协同」限制", () => {
  const p = { agent: "laptop/chatgpt", exec: "chatgpt", device: "laptop", status: "started", running: true, task: "查一下 CI 为什么超时", task_type: "只读调查", talk: "", at: "2026-12-14T07:17:51Z", updated: "2026-12-14T07:18:06Z", count: 2 };
  const reply = (extra: object) => parseParticipants(JSON.stringify({ version: 1, session: "s1", collab: { mode: "auto" }, participants: [p], ...extra }));
  const { value, error } = reply({});
  assert.equal(error, null);
  assert.deepEqual(value, { session: "s1", collab: { mode: "auto" }, participants: [p] });
  const bare = reply({ participants: [{ agent: "server/antigravity", status: "done", at: "2026-12-14T07:18:58Z" }] }).value!.participants[0]!;
  assert.deepEqual([bare.exec, bare.device, bare.running, bare.task, bare.talk, bare.updated, bare.count], ["antigravity", "server", false, "", "", "2026-12-14T07:18:58Z", 1], "缺的字段按 agent 和 at 补");
  assert.deepEqual(reply({ collab: { mode: "only", agent: "grok", effort: "high" } }).value!.collab, { mode: "only", agent: "grok", model: "", effort: "high" });
  assert.match(reply({ participants: [{ ...p, running: "yes" }] }).error!, /running 不是布尔值/);
  assert.match(parseParticipants(JSON.stringify({ version: 1, collab: { mode: "auto" }, participants: [] })).error!, /session/);
});

test("讨论原话：每一轮的问题、问了谁、各家回答（失败的带原因、还没答的不在 answers 里）", () => {
  const answer = { agent: "laptop/chatgpt", record: "t-20261214-071751-ad79e6-1-1", status: "done", model: "gpt-6.3-astra", effort: "low", text: "按会话分文件。", error: "", duration_s: 14, at: "2026-12-14T07:18:06Z" };
  const talk = {
    version: 1, id: "t-20261214-071751-ad79e6", session: "s1", created: "2026-12-14T07:17:51Z", updated: "2026-12-14T07:19:27Z",
    rounds: [{ round: 1, at: "2026-12-14T07:17:51Z", question: "分文件还是 SQLite？", agents: ["laptop/chatgpt", "server/antigravity"], answers: [answer, { agent: "server/antigravity", record: "t-20261214-071751-ad79e6-1-2", status: "failed", error: "越界：要读文件" }] }],
  };
  const { value, error } = parseTalk(JSON.stringify(talk));
  assert.equal(error, null);
  assert.equal(value!.id, "t-20261214-071751-ad79e6");
  const round = value!.rounds[0]!;
  assert.deepEqual([round.round, round.question, round.agents], [1, "分文件还是 SQLite？", ["laptop/chatgpt", "server/antigravity"]]);
  assert.deepEqual(round.answers[0], answer);
  assert.deepEqual(round.answers[1], { agent: "server/antigravity", record: "t-20261214-071751-ad79e6-1-2", status: "failed", model: "", effort: "", text: "", error: "越界：要读文件", duration_s: undefined, at: "" });
  assert.match(parseTalk(JSON.stringify({ ...talk, rounds: [{ ...talk.rounds[0], round: "1" }] })).error!, /round 不是数字/);
});

test("托管记录：原样带回旧值、新值、谁改的、来源、原因、撤销的是哪条；早期没有编号、来源的也能读", () => {
  const changes = [
    { id: "c2", at: "2026-12-14T05:30:01Z", path: "agents.laptop/chatgpt.model", old: "gpt-6.2-sol", new: "gpt-6.3-astra", by: "managed", source: "chatgpt model/list", reason: "跟官方推荐的默认模型" },
    { id: "c1", at: "2026-12-14T05:18:34Z", path: "agents.laptop/chatgpt.version", old: "0.177.4", new: "0.169.1", by: "cli", undo: "c0", reason: "撤销升级" },
    { at: "2026-12-12T06:14:53Z", path: "agents", old: null, new: { synced: ["laptop/chatgpt"] }, by: "cli" },
  ];
  const { value, error } = parseChanges(JSON.stringify({ version: 1, changes }));
  assert.equal(error, null);
  assert.deepEqual(value![0], { ...changes[0], undo: "", revert: "", session: "", why: "" });
  assert.deepEqual([value![1]!.undo, value![1]!.source], ["c0", ""]);
  assert.deepEqual([value![2]!.id, value![2]!.reason, value![2]!.new], ["", "", { synced: ["laptop/chatgpt"] }]);
  assert.match(parseChanges(JSON.stringify({ version: 1, changes: [{ id: "c", path: "agents.x.model", by: "ui" }] })).error!, /at 不是字符串/);
});

test("登记表的托管字段：锁定、版本、账号类型、暂停、探测到的（额度窗口）、能不能讨论、模型的官方说明和中转；设备的探测", () => {
  const observed = {
    installed: true, version: "0.177.4", login: "account", plan: "Plus", device_model: "gpt-6.1-sol", device_effort: "low", provider: "", quota_error: "", relay_error: "", error: "", paused: "",
    probed_at: "2026-12-14T07:05:29Z", models_at: "2026-12-14T07:05:29Z", install: "npm", pending: null,
    quota: { allowed: null, plan: "Plus", checked_at: "2026-12-14T07:05:29Z", windows: [{ name: "5 小时", used: 25.0, minutes: 300, resets_at: "2026-12-14T11:29:14Z" }, { name: "每周", used: 81.5, minutes: 10080, resets_at: null }] },
  };
  const pause = { kind: "failures", reason: "连续 3 次失败", at: "2026-12-14T07:00:00Z", until: "2026-12-14T08:00:00Z" };
  const model = { id: "gpt-6.3-astra", name: "GPT-6.3-Astra", desc: "Our most capable model.", efforts: ["low", "high"], default_effort: "low", notes: "", relay: true };
  const devices = [
    { name: "laptop", os: "windows", online: true, probed_at: "2026-12-14T07:05:29Z", error: "", found: [{ exec: "chatgpt", installed: true, version: "0.177.4", login: "account", registered: true }] },
    { name: "desktop", os: "windows", online: false, probed_at: null, error: "ssh 超时", found: [] },
  ];
  const { value, error } = parseAgentList(list({ agents: [agent({ locked: ["enabled", "model"], version: "0.177.4", billing: "subscription", pause, observed, talk: true, models: [model] })], devices }));
  assert.equal(error, null);
  const a = value!.agents[0]!;
  assert.deepEqual([a.locked, a.version, a.billing, a.talk, a.pause], [["enabled", "model"], "0.177.4", "subscription", true, pause]);
  assert.deepEqual([a.observed!.plan, a.observed!.install, a.observed!.probed_at, a.observed!.quota!.checked_at], ["Plus", "npm", "2026-12-14T07:05:29Z", "2026-12-14T07:05:29Z"]);
  assert.deepEqual(a.observed!.quota!.windows[1], { name: "每周", used: 81.5, minutes: 10080, resets_at: null });
  assert.deepEqual(a.models[0], { id: "gpt-6.3-astra", notes: "", name: "GPT-6.3-Astra", desc: "Our most capable model.", efforts: ["low", "high"], relay: true });
  assert.deepEqual(value!.devices.map((d) => [d.name, d.online, d.probed_at, d.error, d.found.map((f) => f.exec)]), [["laptop", true, "2026-12-14T07:05:29Z", "", ["chatgpt"]], ["desktop", false, "", "ssh 超时", []]]);
});

test("托管字段都可以没有（旧 cc-agents）：不锁、没暂停、没探测、不能讨论、模型只有说明、没有设备列表", () => {
  const a = info();
  assert.deepEqual([a.locked, a.version, a.billing, a.pause, a.observed, a.talk], [[], "", null, null, null, false]);
  assert.deepEqual(a.models[0], { id: "gpt-6.1-sol", notes: "复杂任务的默认选择", name: "", desc: "", efforts: [], relay: null });
  assert.deepEqual(parseAgentList(list()).value!.devices, []);
  const bare = info({ observed: { login: "apikey" } } as object);
  assert.deepEqual([bare.observed!.login, bare.observed!.quota, bare.observed!.error, bare.observed!.installed], ["apikey", null, "", true]);
  assert.match(parseAgentList(list({ agents: [agent({ observed: { quota: { checked_at: "t", windows: [{ name: "x", used: "25" }] } } })] })).error!, /used 不是数字/);
  assert.match(parseAgentList(list({ agents: [agent({ pause: { kind: "login" } })] })).error!, /reason 不是字符串/);
});

test("旧 hubd 的报错认得出来", () => {
  assert.ok(isAgentsUnsupported("无法解析消息：unknown variant `agents`, expected one of `start`, `list`"));
  assert.ok(!isAgentsUnsupported("无法解析消息：unknown variant `host_load`, expected …"));
});

test("状态、来源、审查结果的文字", () => {
  assert.deepEqual(["started", "queued", "done", "failed", "expired", "cancelled", "?", undefined].map(statusText), ["进行中", "排队中", "完成", "失败", "已过期", "已撤销", "?", "未知"]);
  assert.deepEqual([statusTone("done"), statusTone("failed"), statusTone("queued"), statusTone("started"), statusTone("expired")], ["ok", "bad", "wait", "busy", "muted"]);
  assert.equal(originText("cc-exec"), "会话里派的");
  assert.equal(originText("bot:demo-trending/dig"), "bot demo-trending · dig");
  assert.equal(originText("bot:x"), "bot x");
  assert.equal(originText(undefined), "");
  assert.deepEqual([reviewText("pass"), reviewText("fail"), reviewText("")], ["审查通过", "审查不通过", ""]);
});

test("耗时、费用、成绩", () => {
  assert.deepEqual([41, 60, 125, 3600, 3720, 7260].map(durationText), ["41 秒", "1 分", "2 分 5 秒", "1 小时", "1 小时 2 分", "2 小时 1 分"]);
  assert.equal(durationText(undefined), "");
  assert.deepEqual([costText(0.12), costText(0.004), costText(0), costText(1.4), costText(undefined)], ["$0.12", "<$0.01", "$0.00", "$1.40", ""]);
});

test("多久以前：刚刚、分钟、小时，一天以上写时间；中枢自己显示成“服务器”", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  assert.deepEqual([at(0.5), at(2), at(59), at(61), at(23 * 60 + 59)].map((t) => agoText(t, now)), ["刚刚", "2 分钟前", "59 分钟前", "1 小时前", "23 小时前"]);
  assert.equal(agoText(new Date(2026, 11, 11, 9, 5).toISOString(), now), "昨天 09:05");
  assert.equal(agoText("乱写的", now), "乱写的");
  assert.equal(agoText("", now), "");
  assert.deepEqual([deviceName("server"), deviceName("laptop")], ["服务器", "laptop"]);
});

test("时间：今天、昨天、明天、本年、跨年；作废时间", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo, d, h, mi).toISOString();
  assert.equal(whenText(at(2026, 11, 12, 9, 7), now), "今天 09:07");
  assert.equal(whenText(at(2026, 11, 11, 23, 30), now), "昨天 23:30");
  assert.equal(whenText(at(2026, 11, 13, 0, 30), now), "明天 00:30", "恢复、作废时间常在明天");
  assert.equal(whenText(at(2026, 11, 14, 8, 0), now), "12-14 08:00");
  assert.equal(whenText(at(2026, 11, 5, 8, 0), now), "12-05 08:00");
  assert.equal(whenText(at(2025, 11, 30, 8, 0), now), "2025-12-30 08:00");
  assert.equal(whenText("乱写的", now), "乱写的");
  assert.equal(whenText(undefined, now), "");
  assert.equal(expiryText({ expires: at(2026, 11, 13, 14, 0) }, now), "明天 14:00 作废");
  assert.equal(expiryText({ expires: at(2026, 11, 13, 14, 0), expired: true }, now), "已作废");
  assert.equal(expiryText({}, now), "");
});

test("派活记录按天分组：今天、昨天、本年写月-日、跨年带年份；组内保持新的在前，时间读不懂的放最后", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = (y: number, mo: number, d: number, h: number) => new Date(y, mo, d, h, 0).toISOString();
  const recs = [
    { id: "a", agent: "x", at: at(2026, 11, 12, 14) }, { id: "b", agent: "x", at: at(2026, 11, 12, 9) }, { id: "c", agent: "x", at: at(2026, 11, 11, 23) },
    { id: "f", agent: "x", at: "乱写的" }, { id: "d", agent: "x", at: at(2026, 11, 5, 8) }, { id: "e", agent: "x", at: at(2025, 11, 30, 8) },
  ];
  assert.deepEqual(dayGroups(recs, now).map((g) => [g.label, g.records.map((r) => r.id)]), [
    ["今天", ["a", "b"]], ["昨天", ["c"]], ["12-05", ["d"]], ["2025-12-30", ["e"]], ["时间不明", ["f"]],
  ]);
  assert.equal(clockText(at(2026, 11, 12, 9)), "09:00");
  assert.equal(clockText("乱写的"), "");
});

test("派活记录按状态筛选：进行中、排队、完成、失败、其他（过期、撤销、不认识的）；没有的状态不列", () => {
  const recs = ["started", "queued", "done", "done", "failed", "expired", "cancelled", undefined, "weird"].map((status, i) => ({ id: String(i), agent: "x", at: "t", status }));
  assert.deepEqual(recordFilters(recs), [
    { key: "all", label: "全部", count: 9 }, { key: "started", label: "进行中", count: 1 }, { key: "queued", label: "排队", count: 1 },
    { key: "done", label: "完成", count: 2 }, { key: "failed", label: "失败", count: 1 }, { key: "other", label: "其他", count: 4 },
  ]);
  assert.deepEqual(filterRecords(recs, "other").map((r) => r.id), ["5", "6", "7", "8"]);
  assert.equal(filterRecords(recs, "all").length, 9);
  assert.deepEqual(recordFilters([{ id: "1", agent: "x", at: "t", status: "done" }]).map((f) => f.key), ["all", "done"]);
});

test("智能体的显示名照官方大小写；没收录的种类原样", () => {
  assert.equal(agentName("chatgpt"), "ChatGPT");
  assert.equal(agentName("grok"), "Grok");
  assert.equal(agentName("antigravity"), "Antigravity");
  assert.equal(agentName("other"), "other");
  assert.equal(agentText("laptop/chatgpt"), "laptop 的 ChatGPT");
  assert.equal(agentText("server/antigravity"), "服务器的 Antigravity");
  assert.equal(agentText("grok"), "Grok");
});

test("在线状态和执行器行上的标记", () => {
  assert.deepEqual([true, false, null].map((o) => onlineView(o).text), ["在线", "离线", "不知道"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "已登录", pause: null }), []);
  assert.deepEqual(agentFlags({ enabled: false, login: "未登录", pause: null }).map((f) => f.text), ["已停用", "未登录"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "未安装", pause: null }).map((f) => f.text), ["未安装"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "没检测过", pause: null }), []);
  assert.deepEqual(agentFlags({ enabled: true, login: "已登录", pause: { kind: "login", reason: "登录失效", at: "t", until: null } }), [{ text: "暂停", tone: "wait" }]);
});

test("按设备分组：设备按名字、组内按种类排；设备在线取执行器里最好的", () => {
  const all = [info({ key: "desktop/grok", device: "desktop", exec: "grok", online: false }), info({ key: "laptop/chatgpt" }), info({ key: "desktop/chatgpt", device: "desktop", exec: "chatgpt", online: false })];
  const groups = groupByDevice(all);
  assert.deepEqual(groups.map((g) => [g.device, g.agents.map((a) => a.exec), g.online]), [["desktop", ["chatgpt", "grok"], false], ["laptop", ["chatgpt"], true]]);
  assert.equal(groupByDevice([info({ online: null })])[0]!.online, null);
  assert.deepEqual(groupByDevice([]), []);
});

test("产品标志按种类对应（用户 12-15 要真实的产品图标）：ChatGPT、grok、antigravity 各用自己的；写了设备的也认；别的种类（以后加的、12-15 去掉的 cursor）和空的用通用图标", () => {
  assert.deepEqual(["chatgpt", "grok", "antigravity"].map(agentBrand), ["chatgpt", "grok", "antigravity"]);
  assert.deepEqual(["laptop/chatgpt", "server/antigravity"].map(agentBrand), ["chatgpt", "antigravity"]);
  for (const other of ["cursor", "laptop/cursor", "qwen", "", "codex-ro"]) assert.equal(agentBrand(other), null, other);
});

test("ChatGPT 的代号 12-24 起是 chatgpt，以前是 codex：旧对话里写的、没升级的服务器给的都认得，名字和标志一样", () => {
  assert.deepEqual(["codex", "Codex", "laptop/codex"].map(agentText), ["ChatGPT", "ChatGPT", "laptop 的 ChatGPT"]);
  assert.deepEqual(["codex", "Codex", "laptop/codex"].map(agentBrand), ["chatgpt", "chatgpt", "chatgpt"]);
  assert.deepEqual(["codex", "laptop/codex", "laptop/chatgpt", "server/gemini", "qwen", "laptop/qwen"].map(refOf),
    ["chatgpt", "laptop/chatgpt", "laptop/chatgpt", "server/antigravity", "qwen", "laptop/qwen"]);
  setServerNames({ codex: { shown: "ChatGPT", aliases: ["codex", "chatgpt"] } });
  try {
    assert.deepEqual(["laptop/chatgpt", "laptop/codex"].map(refOf), ["laptop/codex", "laptop/codex"], "没升级的服务器：照它登记表里的代号");
    assert.deepEqual([agentText("laptop/codex"), agentBrand("laptop/codex")], ["laptop 的 ChatGPT", "chatgpt"]);
  } finally {
    setServerNames({});
  }
});

test("选中项失效时回到自动指派", () => {
  assert.equal(validSel("log", []), "log");
  assert.equal(validSel("changes", []), "changes");
  assert.equal(validSel("laptop/chatgpt", [info()]), "laptop/chatgpt");
  assert.equal(validSel("gone/x", [info()]), "auto");
  assert.equal(taskTitle({ id: "i", task: "第一行\n第二行" }), "第一行");
  assert.equal(taskTitle({ id: "i" }), "i");
});

test("请求体", () => {
  assert.deepEqual(JSON.parse(setBody(settingPath("auto"), true)), { path: "settings.auto", value: true });
  assert.deepEqual(JSON.parse(setBody(agentPath("laptop/chatgpt", "model"), "m")), { path: "agents.laptop/chatgpt.model", value: "m" });
  assert.deepEqual(JSON.parse(sessionSetBody("s1", { mode: "auto" })), { session: "s1", value: { mode: "auto" } }, "开着自动也明确存（12-15 晚起，没设过的才跟默认）");
  assert.deepEqual(JSON.parse(sessionSetBody("s1", { mode: "none" })), { session: "s1", value: { mode: "none" } });
  assert.deepEqual(JSON.parse(sessionSetBody("s1", { mode: "only", agent: "chatgpt", model: "", effort: "" })), { session: "s1", value: { mode: "only", agent: "chatgpt" } });
  assert.deepEqual(JSON.parse(sessionSetBody("s1", { mode: "only", agent: "chatgpt", model: "m", effort: "high" })), { session: "s1", value: { mode: "only", agent: "chatgpt", model: "m", effort: "high" } }, "旧 exe 存的模型、强度原样带上");
  assert.deepEqual(JSON.parse(participantsBody("s1")), { session: "s1" });
  assert.deepEqual(JSON.parse(talkBody("t-1")), { id: "t-1" });
  assert.deepEqual(JSON.parse(undoBody("c1")), { id: "c1" });
  assert.deepEqual(JSON.parse(unlockBody("laptop/chatgpt", "model")), { agent: "laptop/chatgpt", field: "model" });
});

// ---- 12-16「协同」放开权限（设计仓库 plans/agents-open.md 轮 2） ----

test("别名认成种类：gemini、反重力、agy 是 Antigravity，chatgpt 是 ChatGPT（大小写都行），显示名和标志照种类", () => {
  assert.deepEqual(["gemini", "反重力", "agy", "Gemini", "chatgpt", "ChatGPT"].map(agentName), ["Antigravity", "Antigravity", "Antigravity", "Antigravity", "ChatGPT", "ChatGPT"]);
  assert.equal(agentText("server/agy"), "服务器的 Antigravity");
  assert.deepEqual(["gemini", "chatgpt", "server/反重力"].map(agentBrand), ["antigravity", "chatgpt", "antigravity"]);
  assert.equal(agentName("cursor"), "cursor");
});

test("登记表的权限档、公司项目、接不接派活：照服务器写的读，缺了报错（12-18 起界面不再照抄 cc-agents 的规矩去补）", () => {
  const a = info({ tier: "read", company: false, works: true });
  assert.deepEqual([a.tier, a.company, a.works], ["read", false, true]);
  const without = (field: string) => {
    const raw: Record<string, unknown> = agent();
    delete raw[field];
    return parseAgentList(list({ agents: [raw] })).error;
  };
  assert.deepEqual(["tier", "company", "works"].map((f) => without(f) !== null), [true, true, true]);
  assert.match(parseAgentList(list({ agents: [agent({ tier: 3 })] })).error!, /tier 不是字符串/);
  assert.match(parseAgentList(list({ agents: [agent({ company: "yes" })] })).error!, /company 不是布尔值/);
});

const approval = (extra: object = {}) => ({
  id: "a-20261216-061130-0f1e2d", created: "2026-12-16T06:11:30Z", expires: "2026-12-16T06:21:30Z", status: "pending",
  agent: "server/antigravity", run: "20261216-061002-a1b2c3", session: "s1", project: "laptop:D:\\app", where: "device",
  what: "git push origin main", why: "往外发东西，规则判不了", category: "", ...extra,
});

test("待批准（cc-agents hub approvals）：每条的字段都读出来，还没定的 by、decided_at 是空串；版本不对、缺必填的报错", () => {
  const decided = approval({ id: "a-20261216-060000-aaaaaa", status: "denied", by: "ui", decided_at: "2026-12-16T06:01:00Z" });
  const { value, error } = parseApprovals(JSON.stringify({ version: 1, approvals: [approval(), decided] }));
  assert.equal(error, null);
  assert.deepEqual(value![0], { ...approval(), by: "", decided_at: "" });
  assert.deepEqual([value![1]!.status, value![1]!.by, value![1]!.decided_at], ["denied", "ui", "2026-12-16T06:01:00Z"]);
  assert.equal(parseApprovals(JSON.stringify({ approvals: [] })).error, VERSION_MISMATCH);
  assert.match(parseApprovals(JSON.stringify({ version: 1, approvals: [approval({ what: 1 })] })).error!, /what 不是字符串/);
});

test("点了卡片的回复（hub decide，不带 version）：改成了没有（先点的算数）和那一条；请求体写编号和决定", () => {
  const ok = parseDecide(JSON.stringify({ ok: true, ...approval({ status: "allowed", by: "ui", decided_at: "2026-12-16T06:12:00Z" }) }));
  assert.equal(ok.error, null);
  assert.deepEqual([ok.value!.ok, ok.value!.approval.status, ok.value!.approval.id], [true, "allowed", "a-20261216-061130-0f1e2d"]);
  const late = parseDecide(JSON.stringify({ ok: false, ...approval({ status: "expired", by: "timeout", decided_at: "2026-12-16T06:21:30Z" }) }));
  assert.deepEqual([late.value!.ok, late.value!.approval.by], [false, "timeout"]);
  assert.equal(parseDecide(JSON.stringify({ version: 2, ok: true, ...approval() })).error, VERSION_MISMATCH);
  assert.match(parseDecide(JSON.stringify({ ...approval() })).error!, /ok 不是布尔值/);
  assert.equal(decideBody("a-20261216-061130-0f1e2d", "deny"), '{"id":"a-20261216-061130-0f1e2d","decision":"deny"}');
});

test("登记表带的叫法和派活规矩（12-17 起服务器给，界面不再自己抄）：照写的读；旧服务器没有时是空的", () => {
  const listed = parseAgentList(JSON.stringify({
    version: 1, settings: { auto: false }, agents: [],
    names: { chatgpt: { shown: "ChatGPT", aliases: ["chatgpt", "chatgpt"] } },
    rules: [{ key: "edit", title: "改代码", text: "派给服务器上的直接派" }, { key: "never", title: "碰钱、账号、对外发消息", text: "一律不派", tone: "bad" }],
  }));
  assert.equal(listed.error, null);
  assert.deepEqual(listed.value!.rules.map((r) => [r.key, r.tone]), [["edit", ""], ["never", "bad"]]);
  assert.deepEqual(listed.value!.names, { chatgpt: { shown: "ChatGPT", aliases: ["chatgpt", "chatgpt"] } });
  const old = parseAgentList(JSON.stringify({ version: 1, settings: { auto: false }, agents: [] }));
  assert.deepEqual([old.value!.names, old.value!.rules], [{}, []]);
  assert.notEqual(parseAgentList(JSON.stringify({ version: 1, settings: { auto: false }, agents: [], rules: [{ key: "x" }] })).error, null);
});

test("记录页按智能体筛：全部，再是有记录的各家（记录多的在前），带条数；正在筛的那家没有记录也列着", () => {
  assert.deepEqual(agentFilters(["laptop/chatgpt", "server/grok", "server/grok", ""], null), [
    { key: "", label: "全部智能体", count: 4 }, { key: "server/grok", label: "服务器的 Grok", count: 2 }, { key: "laptop/chatgpt", label: "laptop 的 ChatGPT", count: 1 },
  ]);
  assert.deepEqual(agentFilters(["laptop/chatgpt"], "server/grok").map((f) => [f.key, f.count]), [["", 1], ["laptop/chatgpt", 1], ["server/grok", 0]]);
});
