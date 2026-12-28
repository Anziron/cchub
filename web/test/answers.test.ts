// 提问卡片答到哪了，和答完以后留下的记录：说了话的是你的气泡（每题一行），跳过、没有回答的是一行灰字
// （12-21、12-26 用户定，设计仓库 plans/ask-card.md、ui-polish.md）。结果的写法照真实会话：答了是 CLI 的英文原文加
// 结构化的 `tool_use_result.answers`；跳过、打字回复是 cchub 自己发的两句话。
// 运行：cd web && node --test test/answers.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { answersFor, isOneTap, nextQuestion, openQuestion, optionLabel, pickOption, questionRecord, REPLY_PREFIX, SKIPPED, startAsk, typeOther } from "../src/answers.ts";
import type { Question, ToolItem } from "../src/model.ts";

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

test("答了：气泡里写标题和你的答案，标题用 header", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: answered(`"${LOGIN}"="我登好了"`), answers: { [LOGIN]: "我登好了" } }));
  assert.equal(record?.status, "answered");
  assert.deepEqual(record?.said, [{ title: "登录", text: "我登好了" }]);
  assert.equal(record?.note, undefined);
  assert.deepEqual(record?.rows, [{ title: "登录", question: LOGIN, answer: "我登好了" }]);
});

test("一次问几题：每题一行", () => {
  const record = questionRecord(ask([{ question: "用哪个颜色？", header: "颜色" }, { question: "多大？", header: "尺寸" }], { result: answered("…"), answers: { "用哪个颜色？": "蓝", "多大？": "大, 特大" } }));
  assert.deepEqual(record?.said, [{ title: "颜色", text: "蓝" }, { title: "尺寸", text: "大, 特大" }]);
});

test("气泡里不带选项末尾的“（推荐）”；点开看到的答案、打字写的原话都不动", () => {
  const pick = questionRecord(ask([{ question: "放在哪？", header: "位置" }, { question: "谁能看？", header: "权限" }], { result: answered("…"), answers: { "放在哪？": "列表右上角（推荐）", "谁能看？": "管理员 (推荐), 财务" } }));
  assert.deepEqual(pick?.said?.map((row) => row.text), ["列表右上角", "管理员, 财务"]);
  assert.deepEqual(pick?.rows.map((row) => row.answer), ["列表右上角（推荐）", "管理员 (推荐), 财务"]);
  const typed = questionRecord(ask([{ question: "放在哪？", header: "位置" }], { result: answered("…"), answers: { "放在哪？": "按（推荐）的那个来，别的不动" } }));
  assert.deepEqual(typed?.said, [{ title: "位置", text: "按（推荐）的那个来，别的不动" }]);
});

test("没有 header 时标题取问题第一行，超过 24 个字截断", () => {
  const question = "要不要把这次的改动直接合并进主分支并且马上发一个新版本给大家用\n第二行";
  const record = questionRecord(ask([{ question }], { result: answered("…"), answers: { [question]: "要" } }));
  assert.deepEqual(record?.said, [{ title: "要不要把这次的改动直接合并进主分支并且马上发一个…", text: "要" }]);
});

test("跳过：写“你跳过了”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: SKIPPED, isError: true }));
  assert.equal(record?.status, "skipped");
  assert.equal(record?.note, "登录：你跳过了");
  assert.equal(record?.said, undefined);
});

test("在输入框打字回的：气泡里是你的原话，换行照留", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: `${REPLY_PREFIX}先别登。\n我晚点自己来`, isError: true }));
  assert.equal(record?.status, "replied");
  assert.deepEqual(record?.said, [{ title: "登录", text: "先别登。\n我晚点自己来" }]);
});

test("被打断、被拒：写“没有回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: "The user doesn't want to proceed with this tool use. The tool use was rejected.", isError: true }));
  assert.equal(record?.status, "none");
  assert.equal(record?.note, "登录：没有回答");
});

test("卡片被清掉（一轮结束、进程退出）还没人回答：写“没有回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { unanswered: true }));
  assert.equal(record?.note, "登录：没有回答");
});

test("还在等你回答：没有这一行（卡片代表它）", () => {
  assert.equal(questionRecord(ask([{ question: LOGIN, header: "登录" }])), null);
});

test("旧记录没有结构化的答案：写“已回答”", () => {
  const record = questionRecord(ask([{ question: LOGIN, header: "登录" }], { result: answered(`"${LOGIN}"="我登好了"`) }));
  assert.equal(record?.status, "answered");
  assert.equal(record?.note, "登录：已回答");
  assert.equal(record?.said, undefined);
});

test("别的工具不算提问", () => {
  assert.equal(questionRecord({ kind: "tool", id: "t2", name: "Bash", input: { command: "ls" }, result: "a", children: 0 }), null);
});

test("一次几题只答了一部分（在终端里答的）：没答的那题写“没有回答”", () => {
  const record = questionRecord(ask([{ question: "用哪个颜色？", header: "颜色" }, { question: "多大？", header: "尺寸" }], { result: answered("…"), answers: { "用哪个颜色？": "蓝" } }));
  assert.deepEqual(record?.said, [{ title: "颜色", text: "蓝" }, { title: "尺寸", text: "没有回答", blank: true }]);
});

test("打字回了一次几题的提问：标题连着写，只有一行", () => {
  const record = questionRecord(ask([{ question: "用哪个颜色？", header: "颜色" }, { question: "多大？", header: "尺寸" }], { result: `${REPLY_PREFIX}都行`, isError: true }));
  assert.deepEqual(record?.said, [{ title: "颜色、尺寸", text: "都行" }]);
});

// ---- 还没答完的卡片：选到哪了 ----

const single = (header: string, ...labels: string[]): Question => ({ question: `${header}？`, header, options: labels.map((label) => ({ label })) });
const multi = (header: string, ...labels: string[]): Question => ({ ...single(header, ...labels), multiSelect: true });

test("只有一题单选：点一下就是回答；多选、一次几题的要点提交", () => {
  assert.equal(isOneTap([single("颜色", "红", "蓝")]), true);
  assert.equal(isOneTap([multi("颜色", "红", "蓝")]), false);
  assert.equal(isOneTap([single("颜色", "红"), single("尺寸", "大")]), false);
});

test("一题单选：没选时没有答案，选了就是那一项（带“（推荐）”的原样发给 Claude）", () => {
  const qs = [single("颜色", "红（推荐）", "蓝")];
  const start = startAsk(qs);
  assert.equal(answersFor(qs, start), null);
  assert.deepEqual(answersFor(qs, pickOption(qs, start, "红（推荐）")), { "颜色？": "红（推荐）" });
});

test("几题单选：选完一题自动到下一题，最后一题选了停在那，等你提交", () => {
  const qs = [single("颜色", "红", "蓝"), single("尺寸", "大", "小"), single("数量", "一", "二")];
  let p = startAsk(qs);
  assert.equal(p.at, 0);
  p = pickOption(qs, p, "蓝");
  assert.equal(p.at, 1);
  assert.equal(answersFor(qs, p), null);
  p = pickOption(qs, p, "大");
  assert.equal(p.at, 2);
  p = pickOption(qs, p, "二");
  assert.equal(p.at, 2);
  assert.deepEqual(answersFor(qs, p), { "颜色？": "蓝", "尺寸？": "大", "数量？": "二" });
});

test("回头改一题：改完到下一道没答的；都答过了就停在这一题，别的答案不动", () => {
  const qs = [single("颜色", "红", "蓝"), single("尺寸", "大", "小"), single("数量", "一", "二")];
  let p = pickOption(qs, startAsk(qs), "蓝");
  p = pickOption(qs, openQuestion(p, 0), "红");
  assert.equal(p.at, 1);
  // 先看后面的：从最后一题答起，答完绕回前面没答的
  p = pickOption(qs, openQuestion(p, 2), "一");
  assert.equal(p.at, 1);
  p = pickOption(qs, p, "小");
  p = pickOption(qs, openQuestion(p, 0), "蓝");
  assert.equal(p.at, 0);
  assert.deepEqual(answersFor(qs, p), { "颜色？": "蓝", "尺寸？": "小", "数量？": "一" });
});

test("多选：再点一下取消，按选项的顺序交，不自动往下走；“其他”和选中的一起交", () => {
  const qs = [multi("功能", "导出", "筛选", "排序"), single("尺寸", "大", "小")];
  let p = pickOption(qs, startAsk(qs), "排序");
  p = pickOption(qs, p, "导出");
  assert.equal(p.at, 0);
  assert.equal(nextQuestion(qs, p), 1);
  p = pickOption(qs, typeOther(qs, p, " 按月分组 "), "筛选");
  p = pickOption(qs, p, "导出");
  p = pickOption(qs, openQuestion(p, 1), "大");
  assert.deepEqual(answersFor(qs, p), { "功能？": "筛选, 排序, 按月分组", "尺寸？": "大" });
  p = pickOption(qs, pickOption(qs, typeOther(qs, openQuestion(p, 0), ""), "筛选"), "排序");
  assert.equal(answersFor(qs, p), null);
});

test("单选写了“其他”就算它，选项让开；再点选项算选项，写的字还留着；只有空格不算答了", () => {
  const qs = [single("颜色", "红", "蓝"), single("尺寸", "大", "小")];
  let p = typeOther(qs, openQuestion(pickOption(qs, startAsk(qs), "蓝"), 0), "都行，你定");
  assert.deepEqual(p.picks[0], { picked: [], other: "都行，你定" });
  p = pickOption(qs, openQuestion(p, 1), "大");
  assert.deepEqual(answersFor(qs, p), { "颜色？": "都行，你定", "尺寸？": "大" });
  p = pickOption(qs, openQuestion(p, 0), "红");
  assert.deepEqual(p.picks[0], { picked: ["红"], other: "都行，你定" });
  assert.deepEqual(answersFor(qs, p), { "颜色？": "红", "尺寸？": "大" });
  assert.equal(answersFor([qs[0]!], typeOther([qs[0]!], startAsk([qs[0]!]), "  ")), null);
});

test("下一道没答的：当前这题没答时也找得到别的，都答了是 null", () => {
  const qs = [single("颜色", "红"), single("尺寸", "大")];
  assert.equal(nextQuestion(qs, startAsk(qs)), 1);
  assert.equal(nextQuestion(qs, pickOption(qs, pickOption(qs, startAsk(qs), "红"), "大")), null);
});

test("提问里一题都没有（格式不对）：没有答案可交，只能跳过", () => {
  assert.equal(answersFor([], startAsk([])), null);
  assert.equal(isOneTap([]), false);
});

test("选项末尾的“（推荐）”拆出来画成小标签；写在中间的不拆", () => {
  assert.deepEqual(optionLabel("列表右上角（推荐）"), { text: "列表右上角", recommended: true });
  assert.deepEqual(optionLabel("Top right (Recommended)"), { text: "Top right", recommended: true });
  assert.deepEqual(optionLabel("按（推荐）的来"), { text: "按（推荐）的来", recommended: false });
});
