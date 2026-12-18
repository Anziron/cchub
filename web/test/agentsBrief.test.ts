// 设备页“一句话”的显示规则（12-15 减负）：总览的结论和“要你处理”、正在做的一行一句、详情第一层的额度和近 30 天一句话、设置行和“手动”。
// 运行：cd web && node --test test/agentsBrief.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAgentList, parseChanges, parseLog, parseQueue, type AgentInfo, type Approval, type DeviceInfo } from "../src/agents.ts";
import { busyLines, detailRows, dispatchText, overviewHead, quotaBrief, recordSentence, statsText, todoItems, type SessionLike, type TodoInput } from "../src/agentsBrief.ts";
import type { Ask } from "../src/model.ts";

// 时间按本地时间造（同 managed.test.ts），测试不受时区影响。
const NOW = new Date(2026, 11, 14, 16, 0).getTime();
const local = (h: number, m: number, day = 14) => new Date(2026, 11, day, h, m).toISOString();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** 照 `cc-agents hub list` 的样子造执行器，经真的解析得到 AgentInfo。 */
function agents(...raws: object[]): AgentInfo[] {
  const base = {
    key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "gpt-6.1-sol", effort: "", efforts: ["low", "high"], notes: "", scratch: "",
    online: true, login: "已登录", billing: "subscription", locked: [], talk: true, models: [{ id: "gpt-6.1-sol", notes: "" }],
    observed: { installed: true, version: "0.177.4", login: "account", plan: "Plus", install: "npm", probed_at: ago(5), quota: null },
  };
  // 权限档、公司项目、接不接派活照服务器（cc-agents 的 tier_of、company_of、takes_work）给的样子写，写明了的照写的
  const access = (a: { device: string; exec: string }) => ({ tier: "write", company: a.exec === "codex", works: a.device === "server" || a.exec === "codex" });
  const parsed = parseAgentList(JSON.stringify({ version: 1, settings: { auto: false }, agents: raws.map((r) => ({ ...access({ ...base, ...r }), ...base, ...r })) }));
  assert.equal(parsed.error, null);
  return parsed.value!.agents;
}

const input = (extra: Partial<TodoInput> = {}): TodoInput => ({ agents: [], devices: [], queue: [], changes: [], sessions: [], approvals: [], ...extra });
const brief = (extra: Partial<TodoInput>) => todoItems(input(extra), NOW).map((t) => [t.kind, t.text, t.hint, t.action.kind]);

test("要你处理·智能体用不了了：启用着，登录失效、连续失败、找不到，或没登录、没装；你停用的、正在升级的不列", () => {
  const list = agents(
    { key: "laptop/codex", pause: { kind: "failures", reason: "连续 3 次失败", at: ago(20), until: local(17, 40) } },
    { key: "laptop/grok", exec: "grok", pause: { kind: "login", reason: "令牌过期", at: ago(60) } },
    { key: "desktop/codex", device: "desktop", pause: { kind: "missing", reason: "找不到 codex", at: ago(60) } },
    { key: "server/antigravity", device: "server", exec: "antigravity", login: "未登录" },
    { key: "desktop/grok", device: "desktop", exec: "grok", login: "未安装" },
    { key: "home/codex", device: "home", pause: { kind: "upgrade", reason: "正在升级", at: ago(1) } },
    { key: "home/grok", device: "home", exec: "grok", enabled: false, login: "未登录", pause: { kind: "login", reason: "令牌过期", at: ago(60) } },
  );
  assert.deepEqual(brief({ agents: list }), [
    ["agent", "laptop 的 ChatGPT 连续失败，暂停中", "今天 17:40 自动恢复", "agent"],
    ["agent", "laptop 的 Grok 登录失效", "重新登录后自动恢复", "agent"],
    ["agent", "desktop 上找不到 ChatGPT", "装回来后自动恢复", "agent"],
    ["agent", "服务器的 Antigravity 没登录", "", "agent"],
    ["agent", "desktop 上没装 Grok", "", "agent"],
  ]);
});

const device = (name: string, online: boolean | null, probedAgo: number | null = null): DeviceInfo =>
  ({ name, os: "windows", online, probed_at: probedAgo === null ? "" : ago(probedAgo), error: "", found: [] });

test("要你处理·设备离线还有活在排队：按设备合成一条（几个活、最早什么时候作废），点开是那几个活；作废的、设备在线的不算", () => {
  const queue = parseQueue(JSON.stringify({ version: 1, items: [
    { id: "q1", agent: "desktop/codex", device: "desktop", title: "统计覆盖率", at: ago(38), expires: local(15, 0, 15), online: false, expired: false },
    { id: "q2", agent: "desktop/codex", device: "desktop", title: "列出没用到的导出", at: ago(10), expires: local(10, 0, 15), online: false, expired: false },
    { id: "q3", agent: "desktop/codex", device: "desktop", title: "已经作废的", online: false, expired: true },
    { id: "q4", agent: "laptop/codex", device: "laptop", title: "设备在线，马上派", online: true },
    { id: "q5", agent: "home/codex", title: "旧 cc-agents 不报设备和在线：看设备列表" },
  ] })).value!;
  const todos = todoItems(input({ queue, devices: [device("home", false)] }), NOW);
  assert.deepEqual(todos.map((t) => [t.kind, t.text, t.hint, t.action.kind]), [
    ["queue", "desktop 离线，2 个活等它上线", "明天 10:00 前不上线就作废", "queue"],
    ["queue", "home 离线，1 个活等它上线", "", "queue"],
  ]);
  assert.deepEqual(todos[0]!.action.kind === "queue" && todos[0]!.action.items.map((q) => q.id), ["q1", "q2"]);
});

const ask = (command: string, extra: object = {}): Ask => ({ requestId: "r1", kind: "approval", toolName: "Bash", input: { command }, questions: [], sent: false, ...extra });
const session = (id: string, title: string, asks: Ask[], extra: Partial<SessionLike> = {}): SessionLike =>
  ({ id, title, running: true, archived: false, thread: { asks: new Map(asks.map((a, i) => [`${id}-${i}`, a])) }, ...extra });

test("要你处理·等你批准的派活：会话里 Claude 跑 cc-exec 派活或讨论，卡在审批卡片上；别的审批、点过的、过期的、会话不在跑或关掉的不算", () => {
  const sessions = [
    session("s1", "修复重试逻辑", [ask("cd /mnt/laptop/d/demo-api && cc-exec run codex rw .cc/task.md")]),
    session("s2", "看看缓存方案", [ask("/usr/local/bin/cc-exec ask --follow t-20261214-101500-9f3c2a grok,laptop/codex /tmp/q.md")]),
    session("s3", "修登录接口", [ask("echo hi > marker")]),
    session("s4", "已经点过", [ask("cc-exec run codex ro t.md", { sent: true })]),
    session("s5", "进程不在了", [ask("cc-exec run codex ro t.md")], { running: false }),
    session("s6", "关掉的", [ask("cc-exec run codex ro t.md")], { archived: true }),
    session("s7", "卡片过期", [ask("cc-exec run codex ro t.md", { expired: true })]),
    session("s8", "只是写在任务单里", [ask("cat > .cc/t.md <<'EOF'\ncc-exec run codex rw 任务单里的一行\nEOF")]),
  ];
  const todos = todoItems(input({ sessions }), NOW);
  assert.deepEqual(todos.map((t) => [t.kind, t.text, t.hint, t.action]), [
    ["approval", "「修复重试逻辑」里 Claude 要派 ChatGPT 改代码", "等你批准", { kind: "session", session: "s1" }],
    ["approval", "「看看缓存方案」里 Claude 要问 Grok、laptop 的 ChatGPT", "等你批准", { kind: "session", session: "s2" }],
  ]);
});

/** 服务器上的智能体的请示（`cc-agents hub approvals` 的一条）。 */
const request = (extra: Partial<Approval> = {}): Approval => ({
  id: "a-1", created: ago(2), expires: new Date(NOW + 8 * 60_000).toISOString(), status: "pending", agent: "server/antigravity",
  run: "20261214-155500-aaaaaa", session: "s1", project: "", where: "device", what: "git push origin main", why: "往外发东西", category: "", by: "", decided_at: "", ...extra,
});

test("要你处理·服务器上的智能体等你批准（12-17）：对话里派的写是哪个对话、点了进去批；不是在对话里派的（会话列表里没有）就在这里批；定了的、过期的不算", () => {
  const approvals = [
    request(),
    request({ id: "a-2", created: ago(1), session: "", where: "box", what: "curl -sS https://example.com" }),
    request({ id: "a-3", status: "allowed", by: "ui" }),
    request({ id: "a-4", expires: ago(1) }),
  ];
  const todos = todoItems(input({ sessions: [session("s1", "修复重试逻辑", [])], approvals }), NOW);
  assert.deepEqual(todos.map((t) => [t.kind, t.text, t.hint, t.action]), [
    ["request", "「修复重试逻辑」里 Antigravity 要在电脑上执行 git push origin main", "等你批准 · 还剩 8 分钟", { kind: "session", session: "s1" }],
    ["request", "Antigravity 要在服务器的沙箱里做 curl -sS https://example.com", "等你批准 · 还剩 8 分钟 · 不是在对话里派的", { kind: "decide", approval: "a-2" }],
  ]);
});

test("要你处理的顺序：等批准的派活、智能体的请示、用不了的智能体、离线设备上排着的活", () => {
  const queue = parseQueue(JSON.stringify({ version: 1, items: [{ id: "q1", agent: "desktop/codex", device: "desktop", title: "统计覆盖率", online: false }] })).value!;
  const todos = todoItems(input({ queue, agents: agents({ login: "未登录" }), sessions: [session("s1", "修复重试逻辑", [ask("cc-exec run codex ro t.md")])], approvals: [request()] }), NOW);
  assert.deepEqual(todos.map((t) => t.kind), ["approval", "request", "agent", "queue"]);
});

test("总览的结论：没事写“都正常”，有事写几件；都带上次检查是多久以前（设备里最近的一次，没有设备看智能体的）", () => {
  const one = todoItems(input({ agents: agents({ login: "未登录" }) }), NOW);
  assert.deepEqual(overviewHead([], [device("laptop", true, 4), device("desktop", false, 300)], [], NOW), { ok: true, text: "都正常", hint: "4 分钟前检查过" });
  assert.deepEqual(overviewHead(one, [device("laptop", true, 4)], [], NOW), { ok: false, text: "1 件事要你处理", hint: "4 分钟前检查过" });
  assert.equal(overviewHead([], [], agents({ observed: { installed: true, login: "account", probed_at: ago(12) } }), NOW).hint, "12 分钟前检查过");
  assert.equal(overviewHead([], [], [], NOW).hint, "", "还没检查过就不写");
});

test("正在做的一行一句：进行中的写谁在做什么、多久以前开始（3 小时没动静的不算）；排着的只列设备在线、马上派的（离线的在“要你处理”里）", () => {
  const records = parseLog(JSON.stringify({ version: 1, records: [
    { id: "r1", agent: "laptop/codex", at: ago(4), status: "started", task_type: "只读调查", task: "查一下 CI 里为什么偶尔超时\n第二行不要" },
    { id: "r2", agent: "server/antigravity", at: ago(15), status: "started", task_type: "讨论", task: "缓存方案" },
    { id: "r3", agent: "laptop/codex", at: ago(300), updated: ago(200), status: "started", task: "很久没动静" },
    { id: "r4", agent: "laptop/codex", at: ago(30), status: "done", task: "做完的" },
    { id: "q1", agent: "desktop/codex", at: ago(38), status: "queued", task: "排队的看排队列表" },
  ] })).value!;
  const queue = parseQueue(JSON.stringify({ version: 1, items: [
    { id: "q1", agent: "desktop/codex", device: "desktop", title: "统计覆盖率", at: ago(38), online: false },
    { id: "q2", agent: "laptop/codex", device: "laptop", title: "整理日志", at: ago(1), online: true },
  ] })).value!;
  const busy = busyLines(records, queue, [], NOW);
  assert.deepEqual(busy.lines.map((l) => [l.key, l.status, l.text, l.time]), [
    ["r1", "started", "laptop 的 ChatGPT 在查：查一下 CI 里为什么偶尔超时", "4 分钟前"],
    ["r2", "started", "服务器的 Antigravity 在讨论：缓存方案", "15 分钟前"],
    ["q2", "queued", "排队等 laptop 的 ChatGPT：整理日志", "1 分钟前"],
  ]);
  assert.equal(busy.title, "正在做 2 · 排队 1");
  assert.equal(busyLines(records.slice(0, 1), [], [], NOW).title, "正在做 1");
  assert.equal(busyLines([], queue, [], NOW).title, "排队 1", "只有排队的不写“正在做 0”");
  assert.deepEqual(busyLines([], [], [], NOW).lines, []);
});

const seenQuota = (windows: object[], extra: object = {}) =>
  ({ installed: true, login: "account", plan: "Plus", probed_at: ago(5), quota: { allowed: null, plan: "Plus", checked_at: ago(6), windows, ...extra } });
const win = (name: string, used: number, resets_at: string | null = local(19, 18)) => ({ name, used, minutes: 300, resets_at });
const quotaOf = (raw: object) => quotaBrief(agents(raw)[0]!, NOW);

test("详情的额度一句话：还剩多少（看用得最多的窗口，几个窗口时写是哪个）、几点恢复；到 80% 黄、用完红", () => {
  assert.deepEqual(quotaOf({ observed: seenQuota([win("5 小时", 34), win("每周", 62, local(17, 8, 17))]) }), { text: "还剩 38%（每周），12-17 17:08 恢复", tone: "ok" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("grok 额度", 11)]) }), { text: "还剩 89%，今天 19:18 恢复", tone: "ok" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("5 小时", 45), win("每周", 86, local(17, 8, 15))]) }), { text: "还剩 14%（每周），明天 17:08 恢复", tone: "wait" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("每周", 100, null)]) }), { text: "用完了", tone: "bad" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("5 小时", 90, local(15, 0)), win("每周", 30, null)]) }), { text: "还剩 70%（每周）", tone: "ok" }, "过了恢复时间的窗口不算");
});

test("详情的额度一句话：按量计费、还没检查过、读不到、太旧、后台说不能用、窗口都过了恢复时间", () => {
  assert.deepEqual(quotaOf({ billing: "metered", observed: { installed: true, login: "apikey", probed_at: ago(5) } }), { text: "按量计费（API key）", tone: "muted" });
  assert.deepEqual(quotaOf({ observed: null }), { text: "还没检查过", tone: "muted" });
  assert.deepEqual(quotaOf({ observed: { installed: true, login: "account", quota_error: "接口超时" } }), { text: "读不到额度：接口超时", tone: "muted" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("每周", 30)], { checked_at: ago(170) }) }), { text: "额度是 2 小时前读的，太旧了", tone: "muted" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("每周", 30)], { allowed: false }) }), { text: "后台说额度现在不能用", tone: "bad" });
  assert.deepEqual(quotaOf({ observed: seenQuota([win("每周", 90, local(15, 0))]) }), { text: "过了恢复时间，等下次读", tone: "muted" });
  assert.deepEqual(quotaOf({ observed: seenQuota([]) }), { text: "没读到额度", tone: "muted" });
});

test("近 30 天一句话：派了几次、失败几次；没失败、没派过各写一句", () => {
  assert.equal(statsText({ total: 9, done: 6, failed: 1, review_pass: 4, review_fail: 1 }), "派了 9 次，失败 1 次");
  assert.equal(statsText({ total: 2, done: 2, failed: 0, review_pass: 0, review_fail: 0 }), "派了 2 次，没有失败");
  assert.equal(statsText({ total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 }), "没派过活");
});

test("详情的设置行：名字和当前值，托管着的不标、手动改过的（锁定）标“手动”；不能调强度的、没有版本的不列", () => {
  const [codex] = agents({ notes: "主力执行器：只读调查和跨文件改动都可以。\n第二行", effort: "high" });
  assert.deepEqual(detailRows(codex!, { records: 9, changes: 4 }).map((r) => [r.key, r.label, r.value, r.manual]), [
    ["tier", "权限", "可改", false],
    ["company", "公司项目", "放行", false],
    ["model", "默认模型", "gpt-6.1-sol", false],
    ["effort", "推理强度", "high", false],
    ["version", "版本", "0.177.4 · 自动升级", false],
    ["notes", "给 Claude 的备注", "主力执行器：只读调查和跨文件改动…", false],
    ["log", "派活记录", "9 条", false],
    ["changes", "改动记录", "4 条", false],
  ]);
  const [locked] = agents({ model: "gpt-6.1-mini", locked: ["model", "version", "enabled"], version: "0.169.1" });
  assert.deepEqual(detailRows(locked!, { records: null, changes: 0 }).map((r) => [r.key, r.value, r.manual]), [
    ["tier", "可改", false], ["company", "放行", false],
    ["model", "gpt-6.1-mini", true], ["effort", "默认", false], ["version", "0.169.1 · 固定", true], ["notes", "没写", false], ["log", "正在读取", false], ["changes", "0 条", false],
  ]);
  const [grok] = agents({ key: "desktop/grok", exec: "grok", model: "", efforts: [], observed: { installed: true, login: "account", version: "2.0.21", install: "" } });
  assert.deepEqual(detailRows(grok!, { records: 0, changes: 1 }).map((r) => [r.key, r.value]), [
    ["model", "设备上的默认"], ["version", "2.0.21"], ["notes", "没写"], ["log", "0 条"], ["changes", "1 条"],
  ]);
});

test("连续失败的，找得到设下这次暂停的托管改动就给“马上恢复”；找不到只能“看看”", () => {
  const pause = { kind: "failures", reason: "连续 3 次失败", at: ago(20), until: local(17, 40) };
  const list = agents({ pause });
  const changes = parseChanges(JSON.stringify({ version: 1, changes: [{ id: "c1", at: ago(20), path: "agents.laptop/codex.pause", old: null, new: pause, by: "managed" }] })).value!;
  assert.deepEqual(todoItems(input({ agents: list, changes }), NOW)[0]!.action, { kind: "resume", change: "c1", agent: "laptop/codex" });
  assert.deepEqual(todoItems(input({ agents: list }), NOW)[0]!.action, { kind: "agent", agent: "laptop/codex" });
});

test("派活记录一行一句：谁、做到哪（在查 / 查完 / 改完 / 答了 / 没做成 / 排队 / 作废 / 撤销）、做的什么；审查没过的说一声", () => {
  const recs = parseLog(JSON.stringify({ version: 1, records: [
    { id: "a", agent: "laptop/codex", at: ago(4), status: "started", task_type: "只读调查", task: "查一下 CI 超时\n第二行" },
    { id: "b", agent: "laptop/codex", at: ago(30), status: "done", mode: "ro", task: "登录失败的根因", review: "pass" },
    { id: "c", agent: "laptop/codex", at: ago(40), status: "done", mode: "rw", task_type: "改代码", task: "抽出重试函数", review: "fail" },
    { id: "d", agent: "server/antigravity", at: ago(50), status: "done", task_type: "讨论", task: "缓存方案" },
    { id: "e", agent: "laptop/codex", at: ago(60), status: "failed", task: "对比依赖版本" },
    { id: "f", agent: "desktop/codex", at: ago(70), status: "queued", task: "统计覆盖率", expires: local(15, 0, 15) },
    { id: "g", agent: "desktop/codex", at: ago(80), status: "expired", task: "列出没用到的导出" },
    { id: "h", agent: "laptop/codex", at: ago(90), status: "cancelled", task: "找重复样式" },
    { id: "i", agent: "laptop/codex", at: ago(95), status: "weird", task: "不认识的状态" },
    { id: "j", agent: "laptop/codex", at: ago(96), status: "started", mode: "rw", task: "改个配置" },
    { id: "k", agent: "laptop/grok", at: ago(97), status: "started", task_type: "讨论", task: "选哪个" },
  ] })).value!;
  assert.deepEqual(recs.map((r) => recordSentence(r, NOW)), [
    "laptop 的 ChatGPT 在查：查一下 CI 超时",
    "laptop 的 ChatGPT 查完：登录失败的根因",
    "laptop 的 ChatGPT 改完：抽出重试函数（审查没过）",
    "服务器的 Antigravity 答了：缓存方案",
    "laptop 的 ChatGPT 没做成：对比依赖版本",
    "排队等 desktop 的 ChatGPT：统计覆盖率（明天 15:00 前不上线就作废）",
    "desktop 的 ChatGPT 没等到设备上线，作废：列出没用到的导出",
    "撤销了：找重复样式",
    "laptop 的 ChatGPT（weird）：不认识的状态",
    "laptop 的 ChatGPT 在改：改个配置",
    "laptop 的 Grok 在讨论：选哪个",
  ]);
  assert.equal(recordSentence(recs[1]!, NOW, false), "查完：登录失败的根因", "智能体自己的记录里不写是谁");
  assert.equal(recordSentence(recs[5]!, NOW, false), "排队：统计覆盖率（明天 15:00 前不上线就作废）");
});

test("认出派活和讨论的命令（和服务器上把关的钩子 dispatch-gate 同一套）：前面带 timeout、环境变量、bash -c 的也认；heredoc 正文不算；讨论对象去掉模型和强度，auto 写“几个智能体”", () => {
  assert.equal(dispatchText("timeout 600 cc-exec run codex ro t.md"), "要派 ChatGPT 只读调查");
  assert.equal(dispatchText("FOO=1 cc-exec run codex rw t.md -m gpt-6.1-sol"), "要派 ChatGPT 改代码");
  assert.equal(dispatchText("bash -c 'cc-exec run codex ro t.md'"), "要派 ChatGPT 只读调查");
  assert.equal(dispatchText("cc-exec run cursor ro t.md"), null, "12-15 起只派 codex（cursor 去掉了，cc-exec 和钩子都不认）");
  assert.equal(dispatchText("cd /mnt/laptop/d/app && cc-exec run gemini .cc/t.md"), "要派 Antigravity 改代码", "12-16 的新写法，别名照种类说");
  assert.equal(dispatchText("cc-exec run server/antigravity .cc/t.md --tier read"), "要派服务器的 Antigravity 只读调查");
  assert.equal(dispatchText("cc-exec run auto .cc/t.md"), "要自动挑人派活改代码");
  assert.equal(dispatchText("cat > .cc/t.md <<'EOF'\ncc-exec run codex rw 任务单里的一行\nEOF\necho 写好了"), null);
  assert.equal(dispatchText("cat > q.md <<EOF\n问题\nEOF\ncc-exec ask auto q.md"), "要问几个智能体");
  assert.equal(dispatchText("cc-exec ask codex:gpt-6.1-sol@high,laptop/grok q.md"), "要问 ChatGPT、laptop 的 Grok");
  assert.equal(dispatchText("cc-exec ask --follow t-20261214-101500-9f3c2a auto q2.md"), "要问几个智能体");
  assert.equal(dispatchText("cc-exec list"), null);
});

test("读不懂的恢复、作废时间不写进句子；开始了 3 小时没动静的写“很久没动静”", () => {
  assert.deepEqual(quotaOf({ observed: seenQuota([win("每周", 30, "乱写的")]) }), { text: "还剩 70%", tone: "ok" });
  const recs = parseLog(JSON.stringify({ version: 1, records: [
    { id: "q", agent: "desktop/codex", at: ago(70), status: "queued", task: "统计覆盖率", expires: "乱写的" },
    { id: "s", agent: "laptop/codex", at: ago(300), updated: ago(200), status: "started", mode: "ro", task: "很久之前开始的" },
  ] })).value!;
  assert.equal(recordSentence(recs[0]!, NOW), "排队等 desktop 的 ChatGPT：统计覆盖率");
  assert.equal(recordSentence(recs[1]!, NOW), "laptop 的 ChatGPT 很久没动静：很久之前开始的");
});

test("详情的设置行：备注取第一行有字的；可用模型锁定了也算默认模型那一行手动改过", () => {
  const rows = detailRows(agents({ notes: "\n\n  只读调查可以\n第二段", locked: ["models"] })[0]!, { records: 0, changes: 0 });
  assert.equal(rows.find((r) => r.key === "notes")!.value, "只读调查可以");
  assert.equal(rows.find((r) => r.key === "model")!.manual, true);
});


test("智能体详情第一层：接派活的最上面是「权限」「公司项目」两行（12-16）；只接讨论的不显示；查资料档的照样显示（好改回来）", () => {
  const [codex] = agents({});
  assert.deepEqual(detailRows(codex!, { records: 0, changes: 0 }).slice(0, 3).map((r) => [r.key, r.label, r.value, r.manual]), [
    ["tier", "权限", "可改", false], ["company", "公司项目", "放行", false], ["model", "默认模型", "gpt-6.1-sol", false],
  ]);
  const [agy] = agents({ key: "server/antigravity", device: "server", exec: "antigravity", tier: "full", company: false, works: true, locked: ["tier"] });
  assert.deepEqual(detailRows(agy!, { records: 0, changes: 0 }).slice(0, 2).map((r) => [r.key, r.value, r.manual]), [["tier", "完全放开", false], ["company", "不放行", false]]);
  const [research] = agents({ key: "server/antigravity", device: "server", exec: "antigravity", tier: "research", works: false });
  assert.deepEqual(detailRows(research!, { records: 0, changes: 0 }).slice(0, 2).map((r) => [r.key, r.value]), [["tier", "查资料"], ["company", "不放行"]]);
  const [grok] = agents({ key: "desktop/grok", exec: "grok", works: false });
  assert.ok(!detailRows(grok!, { records: 0, changes: 0 }).some((r) => r.key === "tier" || r.key === "company"));
});
