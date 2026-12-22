// 答完的提问在对话里留一行“标题：你答 …”（12-21 用户定，设计仓库 plans/ask-card.md）。结果的写法照真实会话：
// 答了是 CLI 的英文原文加结构化的 `tool_use_result.answers`；跳过、打字回复是 cchub 自己发的两句话。
// 运行：cd web && node --test test/answers.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { questionRecord, REPLY_PREFIX, SKIPPED } from "../src/answers.ts";
import type { ToolItem } from "../src/model.ts";

const LOGIN = "在任一台设备的浏览器里打开下面这个网址，登录并批准：\nhttps://login.example.com/api/auth/login?redirect_uri=%2Fcallback%3Fchallenge%3Dabc\n浏览器显示登录成功后点“我登好了”。";
const options = [{ label: "我登好了" }, { label: "过期了，重来" }];

const ask = (questions: { question: string; header?: string }[], extra: Partial<ToolItem> = {}): ToolItem => ({
  kind: "tool",
  id: "t1",
  name: "AskUserQuestion",
  input: { questions: questions.map((q) => ({ ...q, options, multiSelect: false })) },
  children: 0,
  ...extra,
});

const answered = (pairs: string) => `Your questions have been answered: ${pairs}. You can now continue with these answers in mind.`;

test("答了：一行写“标题：你答 选项”，标题用 header", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: answered(`"${LOGIN}"="我登好了"`), answers: { [LOGIN]: "我登好了" } }));
  assert.equal(record?.status, "answered");
  assert.equal(record?.summary, "登录：你答 我登好了");
  assert.deepEqual(record?.rows, [{ title: "登录", question: LOGIN, answer: "我登好了" }]);
});

test("一次问几题：每题一段，用“；”连起来", () => {
  const record = questionRecord(ask([{ question: "用哪个颜色？", header: "颜色" }, { question: "多大？", header: "尺寸" }], { result: answered("…"), answers: { "用哪个颜色？": "蓝", "多大？": "大, 特大" } }));
  assert.equal(record?.summary, "颜色：你答 蓝；尺寸：你答 大, 特大");
});

test("收起的那一行不带选项末尾的“（推荐）”；点开看到的答案、打字写的原话都不动", () => {
  const pick = questionRecord(ask([{ question: "放在哪？", header: "位置" }, { question: "谁能看？", header: "权限" }], { result: answered("…"), answers: { "放在哪？": "列表右上角（推荐）", "谁能看？": "管理员 (推荐), 财务" } }));
  assert.equal(pick?.summary, "位置：你答 列表右上角；权限：你答 管理员, 财务");
  assert.deepEqual(pick?.rows.map((row) => row.answer), ["列表右上角（推荐）", "管理员 (推荐), 财务"]);
  const typed = questionRecord(ask([{ question: "放在哪？", header: "位置" }], { result: answered("…"), answers: { "放在哪？": "按（推荐）的那个来，别的不动" } }));
  assert.equal(typed?.summary, "位置：你答 按（推荐）的那个来，别的不动");
});

test("没有 header 时标题取问题第一行，超过 24 个字截断", () => {
  const question = "要不要把这次的改动直接合并进主分支并且马上发一个新版本给大家用\n第二行";
  const record = questionRecord(ask([{ question }], { result: answered("…"), answers: { [question]: "要" } }));
  assert.equal(record?.summary, "要不要把这次的改动直接合并进主分支并且马上发一个…：你答 要");
});

test("跳过：写“你跳过了”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: SKIPPED, isError: true }));
  assert.equal(record?.status, "skipped");
  assert.equal(record?.summary, "登录：你跳过了");
});

test("在输入框打字回的：写“你回复 原文”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: `${REPLY_PREFIX}先别登，我晚点自己来`, isError: true }));
  assert.equal(record?.status, "replied");
  assert.equal(record?.reply, "先别登，我晚点自己来");
  assert.equal(record?.summary, "登录：你回复 先别登，我晚点自己来");
});

test("被打断、被拒：写“没有回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: "The user doesn't want to proceed with this tool use. The tool use was rejected.", isError: true }));
  assert.equal(record?.status, "none");
  assert.equal(record?.summary, "登录：没有回答");
});

test("卡片被清掉（一轮结束、进程退出）还没人回答：写“没有回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { unanswered: true }));
  assert.equal(record?.summary, "登录：没有回答");
});

test("还在等你回答：没有这一行（卡片代表它）", () => {
  assert.equal(questionRecord(ask([{ question: LOGIN, header: "登录" }])), null);
});

test("旧记录没有结构化的答案：写“已回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: answered(`"${LOGIN}"="我登好了"`) }));
  assert.equal(record?.status, "answered");
  assert.equal(record?.summary, "登录：已回答");
});

test("别的工具不算提问", () => {
  assert.equal(questionRecord({ kind: "tool", id: "t2", name: "Bash", input: { command: "ls" }, result: "a", children: 0 }), null);
});
