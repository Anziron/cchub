// 智能体页（12-22 用户定，设计仓库 plans/agent-tune.md）：专属对话的编号、状态行、建议句、五行。运行：node --test test/agentPage.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addingRows, answering, ownActivity, ownChatId, ownChatLabel, ownChatOf, ownChatsOf, ownChatTitle, pageRows, pageStatus, suggestions } from "../src/agentPage.ts";
import { parseAgentList, type AgentInfo } from "../src/agents.ts";
import { newThread, type ToolItem } from "../src/model.ts";

const CAN = [
  { key: "go", items: [{ text: "看项目", note: "只看你让它做的那个项目" }, { text: "改代码", note: "改完由 Claude 检查一遍" }] },
  { key: "ask", items: [{ text: "装软件", note: "会动到电脑上项目以外的东西" }] },
  { key: "no", items: [] },
];
/** 照 `cc-agents hub list` 的样子造一个，经真的解析得到。 */
function agent(extra: object = {}): AgentInfo {
  const raw = { key: "laptop/chatgpt", device: "laptop", exec: "chatgpt", enabled: true, online: true, login: "已登录", tier: "write", company: true, works: true, can: CAN, ...extra };
  const parsed = parseAgentList(JSON.stringify({ version: 1, settings: { auto: true }, agents: [raw] }));
  assert.equal(parsed.error, null);
  return parsed.value!.agents[0]!;
}

test("专属对话靠编号认：设备、种类和开始的时间都在里面；普通会话、侧边对话不是", () => {
  const id = ownChatId("old-laptop/chatgpt", 1_766_390_400_000);
  assert.equal(id, "ag_old-laptop_chatgpt_mjgv8jk0");
  assert.equal(ownChatOf(id), "old-laptop/chatgpt");
  assert.equal(ownChatOf("ag_old-laptop_codex_mjgv8jk0"), "old-laptop/chatgpt", "12-24 前开的：编号里是旧代号，还是它的");
  for (const other of ["0b7e4f0c-7d5f-4b54-9a53-1c2d3e4f5a6b", "side-1766390400000-0b7e4f0c", "ag_laptop_chatgpt", "ag_laptop_chatgpt_x_y", "@demo-inbox"]) assert.equal(ownChatOf(other), null, other);
});

test("同一个智能体可以有几个专属对话（12-26 用户要的：能新开、能翻以前的）：最近说过话的在前，收起来的也列着", () => {
  const chat = (key: string, at: number, active: number, archived = false) => ({ id: ownChatId(key, at), updated: active, active, archived });
  const [old, last, closed, grok] = [chat("laptop/chatgpt", 1000, 90), chat("laptop/chatgpt", 5_000_000, 50), chat("laptop/chatgpt", 9_000_000, 70, true), chat("server/grok", 10, 99)];
  assert.deepEqual(ownChatsOf([last, old, closed, grok, { id: "s1", updated: 1, active: 1, archived: false }], "laptop/chatgpt"), [old, closed, last]);
  assert.deepEqual(ownChatsOf([last], "server/grok"), []);
});

test("专属对话的标题写上第一句说的（通知里也看得出是哪个）；历史里只写第一句，以前开的标题里没有，写什么时候开的", () => {
  const id = ownChatId("laptop/chatgpt", new Date(2026, 11, 24, 9, 5).getTime());
  assert.equal(ownChatTitle("laptop 的 ChatGPT", "别让它改代码\n还有别的"), "和 laptop 的 ChatGPT 对话：别让它改代码");
  assert.equal(ownChatTitle("Grok", "字".repeat(80)), `和 Grok 对话：${"字".repeat(40)}`);
  assert.equal(ownChatTitle("Grok", "  "), "和 Grok 对话", "只发了截图");
  assert.equal(ownChatLabel({ id, title: "和 laptop 的 ChatGPT 对话：别让它改代码" }), "别让它改代码");
  assert.equal(ownChatLabel({ id, title: "和 laptop 的 ChatGPT 对话" }), "12/24 09:05 开的");
});

test("状态行：停用 > 离线 > 没登录 > 暂停 > 正在回答 > 自检没过 > 正在做 > 空着；只有在干活时头像才转", () => {
  const pause = { kind: "failures", reason: "连续 3 次派活失败", at: "2026-12-22T08:00:00Z", until: null };
  const run = { id: "r1", agent: "laptop/chatgpt", at: "2026-12-22T08:00:00Z", status: "started", task_type: "改代码", task: "把重试抽成 retry()\n第二行" };
  const all = { enabled: false, online: false, login: "未登录", pause, problem: "没请示就执行了命令" };
  const busy = { answering: true, doing: run };
  const steps: [object, string][] = [
    [all, "停用着，不会有活派给它"],
    [{ ...all, enabled: true }, "这台电脑离线，回来就能用"],
    [{ login: "未登录", pause, problem: all.problem }, "没登录，登录后才能用"],
    [{ login: "未安装" }, "电脑上没装它"],
    [{ pause, problem: all.problem }, "连续失败，暂停中"],
  ];
  for (const [extra, text] of steps) assert.deepEqual(pageStatus(agent(extra), busy), { text, live: false });
  assert.deepEqual(pageStatus(agent({ problem: all.problem }), { answering: false, doing: run }), { text: "自检没过，只能讨论：没请示就执行了命令", live: false });
  assert.deepEqual(pageStatus(agent({ problem: all.problem }), busy), { text: "正在回答你", live: true }, "自检没过的照样能答，答的时候头像也转");
  assert.deepEqual(pageStatus(agent(), busy), { text: "正在回答你", live: true });
  assert.deepEqual(pageStatus(agent(), { answering: false, doing: run }), { text: "正在做：把重试抽成 retry()", live: true });
  assert.deepEqual(pageStatus(agent(), { answering: false, doing: { ...run, task_type: "讨论", task: "缓存放哪" } }), { text: "正在讨论：缓存放哪", live: true });
  const mine = { ...run, task_type: "讨论", task: "你擅长什么", session: ownChatId("laptop/chatgpt", 5) };
  assert.deepEqual(pageStatus(agent(), { answering: false, doing: mine }), { text: "正在回答你", live: true }, "派活记录慢半拍：刚答完那一下不闪成“正在讨论”");
  assert.deepEqual(pageStatus(agent({ online: null }), { answering: false }), { text: "空着，随时可以叫它", live: false }, "在不在线查不到，不当离线");
});

test("建议句：照它现在的样子给，最多三句（正好一行）；调不了权限的不提改代码", () => {
  const models = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(suggestions(agent({ models })), ["它能干什么？", "别让它改代码", "换个更强的模型"]);
  assert.deepEqual(suggestions(agent({ models: [{ id: "a" }, { id: "b", relay: false }] })), ["它能干什么？", "别让它改代码", "记住：大活先拆开再派"], "中转没有的模型换不了");
  assert.deepEqual(suggestions(agent({ tier: "full" })), ["它能干什么？", "别让它改代码", "记住：大活先拆开再派"]);
  assert.deepEqual(suggestions(agent({ tier: "read" })), ["它能干什么？", "让它可以改代码"]);
  assert.deepEqual(suggestions(agent({ tier: "research", works: false })), ["它能干什么？", "让它可以改代码"]);
  assert.deepEqual(suggestions(agent({ key: "laptop/grok", exec: "grok", works: false })), ["它能干什么？", "先别用它"], "电脑上的只能讨论");
  assert.deepEqual(suggestions(agent({ tier: "research", works: false, problem: "一句话都没答" })), ["它能干什么？", "先别用它"], "自检没过的不劝你放宽");
  assert.deepEqual(suggestions(agent({ enabled: false })), ["重新用它", "它能干什么？"]);
  assert.deepEqual(suggestions(agent({ login: "未登录" })), ["重新登录", "先别用它"], "没登录的先帮你登");
  assert.deepEqual([suggestions(null), suggestions(null, true)], [["装到哪一步了？", "先不装了"], ["接着装", "先不装了"]], "还在添加的");
});

test("正在添加的三行：走到的那步在做，前面的做好了，后面的说什么时候轮到；检查完了三步都好", () => {
  const look = (step: string) => addingRows(step).map((r) => `${r.icon} ${r.label} ${r.first.text}${r.none ? "（还没到）" : ""}`);
  assert.deepEqual(look("install"), ["clock 安装 正在装，一般几分钟", "minus 登录 装好了叫你（还没到）", "minus 检查 登录好了自动做（还没到）"]);
  assert.deepEqual(look("login"), ["check 安装 装好了", "clock 登录 等你，照对话里说的做", "minus 检查 登录好了自动做（还没到）"]);
  assert.deepEqual(look("check"), ["check 安装 装好了", "check 登录 登录好了", "clock 检查 正在检查，一般几分钟"]);
  assert.deepEqual(look("done").map((t) => t[0]), ["c", "c", "c"]);
  assert.deepEqual(addingRows("install").map((r) => [r.more.length, r.count]), [[0, false], [0, false], [0, false]], "点不开");
});

test("五行：前三行一句话列全、点开每件事带说明；记忆、调整只露最新一条，其余写还有几条", () => {
  const rows = pageRows(agent({
    memory: [{ text: "先给方案", from: "user" }, { text: "测试先起数据库", from: "review" }],
    adjusted: [{ text: "项目只能看，不能改", was: "可以改代码" }],
  }));
  assert.deepEqual(rows.map((r) => [r.label, r.first.text, r.none, r.more.length, r.count]), [
    ["直接做", "看项目、改代码", false, 2, false],
    ["先问你", "装软件", false, 1, false],
    ["不做", "没有", true, 0, false],
    ["记忆", "先给方案", false, 1, true],
    ["调整", "项目只能看，不能改", false, 0, true],
  ]);
  assert.deepEqual(rows[0]!.more[1], { text: "改代码", note: "改完由 Claude 检查一遍" });
  assert.deepEqual(rows[3]!.more, [{ text: "测试先起数据库", note: "Claude 审查时记的" }]);
  assert.equal(rows[4]!.first.note, "原来：可以改代码");
  const fresh = pageRows(agent());
  assert.deepEqual(fresh.slice(3).map((r) => [r.first.text, r.none]), [["还没有，你交代的话会记在这里", true], ["还没调整过", true]]);
  assert.deepEqual(pageRows(agent({ can: null })), [], "旧服务器没给：不显示这几行");
});

test("它正在回答你：专属对话里最后一次提问还没有结果；答完了、这一轮结束了就不算", () => {
  const thread = newThread();
  const ask = (id: string, result?: string): ToolItem => ({ kind: "tool", id, name: "Bash", input: { command: "cc-exec ask laptop/chatgpt:m /tmp/q.md" }, children: 0, ...(result ? { result } : {}) });
  assert.equal(answering(thread), false);
  thread.phase = "tool";
  thread.items.push(ask("t1"));
  assert.equal(answering(thread), true);
  thread.items = [ask("t1", "讨论编号 t-20261222-081502-4c9e1a。"), { ...ask("t2"), input: { command: "cc-agents list --json" } }];
  assert.equal(answering(thread), false, "后来跑的是别的命令");
  thread.items = [ask("t1")];
  thread.phase = "idle";
  assert.equal(answering(thread), false);
});

test("输入框上面那行：问它的时候说在等它，跑别的命令时不露命令；想、说话、等你动手时照常", () => {
  const thread = newThread();
  const bash = (command: string): ToolItem => ({ kind: "tool", id: "t1", name: "Bash", input: { command }, children: 0 });
  assert.equal(ownActivity(thread, "laptop/chatgpt"), null);
  thread.phase = "tool";
  thread.items = [bash("cc-exec ask laptop/chatgpt:gpt-6.1-sol /tmp/q.md")];
  assert.equal(ownActivity(thread, "laptop/chatgpt"), "正在等 ChatGPT 回答");
  thread.items = [bash("cc-agents list --json | jq .agents")];
  assert.equal(ownActivity(thread, "laptop/chatgpt"), "正在处理");
  thread.reminder = "到电脑上点一下登录";
  assert.equal(ownActivity(thread, "laptop/chatgpt"), null);
});
