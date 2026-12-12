// 设备 / 智能体配置页的纯逻辑：各操作 JSON 的解析和校验、显示文字、按设备分组、校验输入、组请求体。运行：node --test web/test/
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentFlags, agentPath, clockText, costText, dayGroups, defaultsText, durationText, effortOptions, expiryText, filterRecords, groupByDevice, recordFilters, isAgentsUnsupported, modelOptions, notesProblem, onlineView, originText,
  usageRatio,
  parseAgentList, parseDailyCap, parseLog, parseQueue, parseSessionReply, recordsOf, reviewText, sessionSetBody, setBody, settingPath, statTiles, statusText, statusTone,
  taskTitle, validSel, VERSION_MISMATCH, whenText, type AgentInfo,
} from "../src/agents.ts";

const agent = (extra: object = {}) => ({
  key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "", effort: "", efforts: ["low", "high"],
  models: [{ id: "gpt-6.1-sol", notes: "复杂任务的默认选择" }], notes: "手写的说明", scratch: "", online: true, login: "已登录",
  stats: { total: 3, done: 2, failed: 1, review_pass: 1, review_fail: 0 }, ...extra,
});
const list = (extra: object = {}) => JSON.stringify({ version: 1, settings: { auto: false, daily_cap: 20, tz: "Asia/Shanghai", gate_model: "haiku" }, used_today: 2, agents: [agent()], ...extra });
const info = (extra: Partial<AgentInfo> = {}) => parseAgentList(list({ agents: [agent(extra)] })).value!.agents[0]!;

test("登记表：字段都读出来，缺的可选字段补默认值", () => {
  const { value, error } = parseAgentList(list());
  assert.equal(error, null);
  assert.equal(value!.settings.daily_cap, 20);
  assert.equal(value!.used_today, 2);
  assert.equal(value!.settings.broken, undefined);
  const a = value!.agents[0]!;
  assert.deepEqual([a.key, a.online, a.login, a.stats.review_pass], ["laptop/codex", true, "已登录", 1]);
  const bare = parseAgentList(JSON.stringify({ version: 1, settings: { auto: true, daily_cap: 0 }, agents: [{ key: "d/x", device: "d", exec: "x", enabled: false }] }));
  assert.equal(bare.error, null);
  assert.deepEqual([bare.value!.agents[0]!.online, bare.value!.agents[0]!.model, bare.value!.agents[0]!.login, bare.value!.agents[0]!.stats.total], [null, "", "没检测过", 0]);
  assert.equal(parseAgentList(list({ settings: { auto: false, daily_cap: 5, broken: "文件坏了" } })).value!.settings.broken, "文件坏了");
});

test("解析不抛异常：版本不对、不是 JSON、字段类型不对都返回错误文字", () => {
  assert.equal(parseAgentList(list({ version: 2 })).error, VERSION_MISMATCH);
  assert.equal(parseLog(JSON.stringify({ records: [] })).error, VERSION_MISMATCH);
  assert.match(parseAgentList("不是 JSON").error!, /不是 JSON/);
  assert.match(parseAgentList("[]").error!, /格式不对/);
  assert.match(parseAgentList(list({ settings: { auto: "yes", daily_cap: 1 } })).error!, /auto 不是布尔值/);
  assert.match(parseAgentList(list({ agents: [agent({ enabled: 1 })] })).error!, /laptop\/codex的 enabled 不是布尔值/);
  assert.match(parseAgentList(list({ agents: [agent({ online: "yes" })] })).error!, /online/);
  assert.match(parseAgentList(list({ agents: [agent({ models: [{ notes: "x" }] })] })).error!, /id 不是字符串/);
  assert.match(parseAgentList(list({ agents: "x" })).error!, /agents 不是列表/);
});

test("派活记录：除 id、agent、at 外的字段都可以没有", () => {
  const text = JSON.stringify({ version: 1, records: [{ id: "a", agent: "laptop/codex", at: "2026-12-12T09:17:55Z" }, { id: "b", agent: "x", at: "t", status: "done", duration_s: 41, cost_usd: 0.12, queued: true, review: "pass" }] });
  const { value, error } = parseLog(text);
  assert.equal(error, null);
  assert.equal(value![0]!.status, undefined);
  assert.deepEqual([value![1]!.duration_s, value![1]!.cost_usd, value![1]!.queued], [41, 0.12, true]);
  assert.match(parseLog(JSON.stringify({ version: 1, records: [{ id: "a", agent: "x" }] })).error!, /at 不是字符串/);
  assert.match(parseLog(JSON.stringify({ version: 1, records: [{ id: "a", agent: "x", at: "t", duration_s: "41" }] })).error!, /duration_s 不是数字/);
});

test("排队的活和对话里的指定", () => {
  const q = parseQueue(JSON.stringify({ version: 1, items: [{ id: "q1", agent: "desktop/codex", title: "统计覆盖率", online: false, expired: false }] }));
  assert.equal(q.value![0]!.online, false);
  assert.match(parseQueue(JSON.stringify({ version: 1, items: [{ agent: "x" }] })).error!, /id/);
  const none = parseSessionReply(JSON.stringify({ version: 1, session: "s1", value: null }));
  assert.deepEqual(none.value, { session: "s1", value: null });
  const some = parseSessionReply(JSON.stringify({ version: 1, session: "s1", value: { exec: "codex", model: "", effort: "high", fast: true } }));
  assert.deepEqual(some.value!.value, { exec: "codex", model: "", effort: "high", fast: true });
  assert.match(parseSessionReply(JSON.stringify({ version: 1, value: null })).error!, /session/);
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

test("近 30 天的数字卡片：派活、完成（占比）、失败（有就标红）、审查通过（审过的里通过几个，没审过写 —）", () => {
  assert.deepEqual(statTiles({ total: 9, done: 6, failed: 1, review_pass: 4, review_fail: 1 }), [
    { label: "派活", value: "9" }, { label: "完成", value: "6", hint: "67%" }, { label: "失败", value: "1", tone: "bad" }, { label: "审查通过", value: "4 / 5", hint: "80%" },
  ]);
  assert.deepEqual(statTiles({ total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 }), [
    { label: "派活", value: "0" }, { label: "完成", value: "0" }, { label: "失败", value: "0" }, { label: "审查通过", value: "—", hint: "没审查过" },
  ]);
});

test("时间：今天、昨天、本年、跨年；作废时间", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo, d, h, mi).toISOString();
  assert.equal(whenText(at(2026, 11, 12, 9, 7), now), "今天 09:07");
  assert.equal(whenText(at(2026, 11, 11, 23, 30), now), "昨天 23:30");
  assert.equal(whenText(at(2026, 11, 5, 8, 0), now), "12-05 08:00");
  assert.equal(whenText(at(2025, 11, 30, 8, 0), now), "2025-12-30 08:00");
  assert.equal(whenText("乱写的", now), "乱写的");
  assert.equal(whenText(undefined, now), "");
  assert.equal(expiryText({ expires: at(2026, 11, 13, 14, 0) }, now), "12-13 14:00 作废");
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

test("执行器的默认模型和强度一行字（左栏、总览用）：都没设写“设备上的默认”", () => {
  assert.equal(defaultsText({ model: "", effort: "" }), "设备上的默认");
  assert.equal(defaultsText({ model: "gpt-6.1-mini", effort: "medium" }), "gpt-6.1-mini · medium");
  assert.equal(defaultsText({ model: "", effort: "high" }), "默认模型 · high");
  assert.equal(defaultsText({ model: "gpt-6.1-sol", effort: "" }), "gpt-6.1-sol");
});

test("今天自动派的进度条：超过上限算满；上限是 0 时用过就是满的", () => {
  assert.deepEqual([usageRatio(3, 20), usageRatio(25, 20), usageRatio(0, 0), usageRatio(1, 0)], [0.15, 1, 0, 1]);
});

test("在线状态和执行器行上的标记", () => {
  assert.deepEqual([true, false, null].map((o) => onlineView(o).text), ["在线", "离线", "不知道"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "已登录" }), []);
  assert.deepEqual(agentFlags({ enabled: false, login: "未登录" }).map((f) => f.text), ["已停用", "未登录"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "未安装" }).map((f) => f.text), ["未安装"]);
  assert.deepEqual(agentFlags({ enabled: true, login: "没检测过" }), []);
});

test("按设备分组：设备按名字、组内按种类排；设备在线取执行器里最好的", () => {
  const all = [info({ key: "desktop/cursor", device: "desktop", exec: "cursor", online: false }), info({ key: "laptop/codex" }), info({ key: "desktop/codex", device: "desktop", exec: "codex", online: false })];
  const groups = groupByDevice(all);
  assert.deepEqual(groups.map((g) => [g.device, g.agents.map((a) => a.exec), g.online]), [["desktop", ["codex", "cursor"], false], ["laptop", ["codex"], true]]);
  assert.equal(groupByDevice([info({ online: null })])[0]!.online, null);
  assert.deepEqual(groupByDevice([]), []);
});

test("这个执行器最近的派活、选中项失效时回到自动指派", () => {
  const records = ["a", "b", "a", "c"].map((agent, i) => ({ id: String(i), agent, at: "t" }));
  assert.deepEqual(recordsOf(records, "a").map((r) => r.id), ["0", "2"]);
  assert.equal(recordsOf(records, "a", 1).length, 1);
  assert.equal(validSel("log", []), "log");
  assert.equal(validSel("laptop/codex", [info()]), "laptop/codex");
  assert.equal(validSel("gone/x", [info()]), "auto");
  assert.equal(taskTitle({ id: "i", task: "第一行\n第二行" }), "第一行");
  assert.equal(taskTitle({ id: "i" }), "i");
});

test("模型和强度的下拉：设备上的默认排最前，当前值不在列表里也保留", () => {
  assert.deepEqual(modelOptions(info()).map((o) => o.value), ["", "gpt-6.1-sol"]);
  assert.deepEqual(modelOptions(info({ model: "old-model" })).map((o) => o.value), ["", "gpt-6.1-sol", "old-model"]);
  assert.deepEqual(effortOptions(info({ effort: "max" })).map((o) => o.value), ["", "low", "high", "max"]);
  assert.equal(modelOptions(info())[0]!.label, "设备上的默认");
});

test("每天上限：0 到 1000 的整数；说明最多 2000 字（按字算）", () => {
  assert.equal(parseDailyCap(" 20 ").value, 20);
  assert.equal(parseDailyCap("0").value, 0);
  assert.equal(parseDailyCap("1000").value, 1000);
  for (const bad of ["", "-1", "1.5", "abc", "1001", "１２"]) assert.ok(parseDailyCap(bad).error, `应该拒绝：${bad}`);
  assert.equal(notesProblem("字".repeat(2000)), null);
  assert.match(notesProblem("字".repeat(2001))!, /最多 2000 字，现在 2001 字/);
  assert.equal(notesProblem("😀".repeat(2000)), null, "表情按一个字算");
});

test("请求体", () => {
  assert.deepEqual(JSON.parse(setBody(settingPath("daily_cap"), 30)), { path: "settings.daily_cap", value: 30 });
  assert.deepEqual(JSON.parse(setBody(agentPath("laptop/codex", "notes"), "说明")), { path: "agents.laptop/codex.notes", value: "说明" });
  assert.deepEqual(JSON.parse(sessionSetBody("s1", null)), { session: "s1", value: null });
});
