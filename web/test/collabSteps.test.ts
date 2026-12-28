// 对话里 Claude 派活（cc-exec run）、找人讨论（cc-exec ask）的那一步单独成块（「协同」C，设计仓库 plans/agents-collab.md）：
// 认命令、解析两种输出、定状态、取标题。输出的样子照 agent-config 的 server/bin/cc-exec（dispatch、cmd_ask）和真实会话里的结果写。
// 运行：cd web && node --test test/collabSteps.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { changesOf, execCall, execContext, execState, execTitle, parseDispatch, parseTalk, type ExecCall } from "../src/collabSteps.ts";
import { newThread, type Item, type ToolItem } from "../src/model.ts";

test("认出派活和讨论的命令：前面带 cd、timeout、环境变量、路径、bash -c，后面接管道和重定向都认", () => {
  assert.deepEqual(execCall("cc-exec run chatgpt ro .cc/task.md"), { kind: "dispatch", targets: ["chatgpt"], mode: "ro", file: ".cc/task.md" });
  assert.deepEqual(execCall("cd /mnt/laptop/d/app && timeout 900 cc-exec run chatgpt rw .cc/fix.md -m gpt-6.1-sol -e high -t fix 2>&1 | tail -40"),
    { kind: "dispatch", targets: ["chatgpt"], mode: "rw", file: ".cc/fix.md" });
  assert.deepEqual(execCall("FOO=1 /usr/local/bin/cc-exec ask auto /tmp/q.md"), { kind: "talk", targets: ["auto"], file: "/tmp/q.md" });
  assert.deepEqual(execCall("bash -c 'cc-exec ask chatgpt:gpt-6.1-sol@high,laptop/grok q.md'"), { kind: "talk", targets: ["chatgpt:gpt-6.1-sol@high", "laptop/grok"], file: "q.md" });
  assert.deepEqual(execCall("cc-exec ask --follow t-20261214-101500-9f3c2a auto q2.md --timeout 600"),
    { kind: "talk", targets: ["auto"], file: "q2.md", follow: "t-20261214-101500-9f3c2a" });
});

test("新写法的派活（12-16 起服务器上的智能体）：cc-exec run <智能体|auto> <任务单>，--tier read 是只读调查，别名照写的记", () => {
  assert.deepEqual(execCall("cd /mnt/laptop/d/app && cc-exec run antigravity .cc/task.md 2>&1 | tail -60"), { kind: "dispatch", targets: ["antigravity"], mode: "rw", file: ".cc/task.md" });
  assert.deepEqual(execCall("cc-exec run gemini .cc/t.md --tier read --type 审查"), { kind: "dispatch", targets: ["gemini"], mode: "ro", file: ".cc/t.md", tier: "read" });
  assert.deepEqual(execCall('cc-exec run --tier full auto .cc/t.md -t fix --type "修 bug"'), { kind: "dispatch", targets: ["auto"], mode: "rw", file: ".cc/t.md", tier: "full" });
  assert.deepEqual(execCall("cc-exec run server/antigravity t.md -m gemini-4-neon"), { kind: "dispatch", targets: ["server/antigravity"], mode: "rw", file: "t.md" });
  assert.equal(execCall("cc-exec run auto"), null);
  assert.equal(execCall("cc-exec run gemini t.md extra"), null);
  assert.equal(execCall("cc-exec run --tier read t.md"), null);
});

test("12-24 前的旧对话里 ChatGPT 写的是旧代号 codex：派活、讨论照样认，谁做的、谁答的换成现在的代号", () => {
  assert.deepEqual(execCall("cc-exec run codex ro .cc/task.md"), { kind: "dispatch", targets: ["codex"], mode: "ro", file: ".cc/task.md" });
  const run = parseDispatch("[14:02:11] 在 laptop 上运行 codex（可写，gpt-6.1-sol），派活编号 20261215-140211-a1b2c3，日志 .cc/codex.log\n[14:07:11] 结束，用时 300 秒，退出码 0")!;
  assert.deepEqual([run.agent, run.exec], ["laptop/chatgpt", "chatgpt"]);
  const talk = parseTalk("讨论 t-20261214-071751-ad79e6 第 1 轮：问 laptop/codex、server/antigravity（按写的）\n\n==== laptop/codex（默认模型），用时 14 秒 ====\n选 SQLite。")!;
  assert.deepEqual([talk.asked, talk.answers.map((a) => a.agent)], [["laptop/chatgpt", "server/antigravity"], ["laptop/chatgpt"]]);
});

test("写问题文件的 heredoc 正文不算；只查用法、一条命令里跑两次、参数不全、不是 ChatGPT 的派活都不算（照普通命令显示）", () => {
  assert.deepEqual(execCall("cat > q.md <<'EOF'\n要不要用 cc-exec run chatgpt rw 去改？\nEOF\ncc-exec ask auto q.md"), { kind: "talk", targets: ["auto"], file: "q.md" });
  assert.equal(execCall("cat > .cc/t.md <<'EOF'\ncc-exec run chatgpt rw 任务单里的一行\nEOF\necho 写好了"), null);
  assert.equal(execCall("cc-exec ask --help"), null);
  assert.equal(execCall("cc-exec run -h"), null);
  assert.equal(execCall("cc-exec ask auto q1.md; cc-exec ask auto q2.md"), null);
  assert.equal(execCall("cc-exec ask auto"), null);
  assert.equal(execCall("cc-exec run chatgpt ro"), null);
  assert.equal(execCall("cc-exec run cursor ro t.md"), null);
  assert.equal(execCall("cc-exec runs"), null);
  assert.equal(execCall("cc-exec run-queued 20261214-065840-0bb32a"), null);
  assert.equal(execCall("grep -n 'cc-exec ask' notes.md"), null);
});

const TALK_ID = "t-20261214-071751-ad79e6";
const talkFooter = `讨论编号 ${TALK_ID}。追问：把新问题写进文件，cc-exec ask auto <文件> --follow ${TALK_ID}（auto 就是这一轮这几家）；各家原话：cc-agents talk get ${TALK_ID}`;
const talkOutput = [
  `讨论 ${TALK_ID} 第 1 轮：问 laptop/chatgpt、laptop/grok、server/antigravity（按写的）`,
  "（laptop/chatgpt 是按量计费的）",
  "",
  "==== laptop/chatgpt（gpt-6.1-sol / low），用时 14 秒 ====",
  "按会话分文件，优点是结构简单。",
  "",
  "第二段。",
  "",
  "==== laptop/grok（默认模型） ✗ 超过 20 分钟没答完 ====",
  "",
  "==== server/antigravity（默认模型），用时 42 秒 ====",
  "选 SQLite。",
  "",
  talkFooter,
].join("\n");

test("讨论的输出：编号、第几轮、问了谁，各家原话或没答出来的原因", () => {
  assert.deepEqual(parseTalk(talkOutput), {
    id: TALK_ID,
    round: 1,
    asked: ["laptop/chatgpt", "laptop/grok", "server/antigravity"],
    answers: [
      { agent: "laptop/chatgpt", model: "gpt-6.1-sol / low", seconds: 14, text: "按会话分文件，优点是结构简单。\n\n第二段。" },
      { agent: "laptop/grok", model: "默认模型", error: "超过 20 分钟没答完", text: "" },
      { agent: "server/antigravity", model: "默认模型", seconds: 42, text: "选 SQLite。" },
    ],
  });
});

test("讨论的输出开头被截掉（后台输出只读最后 64KB）也认得出后面几家；不是讨论的输出返回 null", () => {
  const tail = "…前一家的半截话\n\n==== server/antigravity（默认模型），用时 42 秒 ====\n选 SQLite。\n\n" + talkFooter;
  assert.deepEqual(parseTalk(tail), { id: TALK_ID, asked: [], answers: [{ agent: "server/antigravity", model: "默认模型", seconds: 42, text: "选 SQLite。" }] });
  assert.equal(parseTalk("PreToolUse:Bash hook error: 这个对话的「协同」关着：要讨论请用户在消息里点名"), null);
  assert.equal(parseTalk("==== 结论 ====\n查完了\n==== 自动核对 ====\n✓ 没有改动"), null);
});

const RUN_ID = "20261215-140211-a1b2c3";
const runFoot = `派活编号 ${RUN_ID}：审查完运行 cc-exec review ${RUN_ID} pass|fail [说明]`;

test("派活的输出：在哪台、怎么跑的、用时，执行器的结论和自动核对，核对通过", () => {
  const out = [
    `[14:02:11] 在 laptop 上运行 chatgpt（只读，每条命令逐条把关，gpt-6.1-sol / high），派活编号 ${RUN_ID}，日志 .cc/chatgpt.log`,
    "[14:09:40] 结束，用时 449 秒，退出码 0",
    "==== 结论 ====",
    "查到三处调用：",
    "- a.ts",
    "- b.ts",
    "==== 自动核对 ====",
    "✓ 只读任务没有改动文件",
    "核对结果：通过",
    runFoot,
  ].join("\n");
  assert.deepEqual(parseDispatch(out), {
    id: RUN_ID, agent: "laptop/chatgpt", device: "laptop", exec: "chatgpt", how: "只读，每条命令逐条把关，gpt-6.1-sol / high", seconds: 449, code: 0,
    conclusion: "查到三处调用：\n- a.ts\n- b.ts", check: "✓ 只读任务没有改动文件", verdict: "pass",
  });
});

test("服务器上的智能体派活（12-16）：是谁写 server/<种类>，项目所在的电脑照写 device；中途的请示行不算结论，把关统计跟在结论后面", () => {
  const out = [
    "项目归属：你自己的",
    `[06:10:02] 在 laptop 上运行 antigravity（在服务器的沙箱里，权限档可改，请示和电脑上的命令逐条把关，它的默认模型），派活编号 ${RUN_ID}，日志 .cc/antigravity.log`,
    "[06:11:30] 等你批准（a-20261216-061130-0f1e2d）：server/antigravity 要在电脑上执行 git push（往外发东西）。在 cchub 对话里或 bot「派活」对话里点；10 分钟没人点按拒绝",
    "[06:14:02] 结束，用时 240 秒，退出码 0",
    "==== 结论 ====",
    "改好了，测试 5 个都过。",
    "",
    "---",
    "状态：完成",
    "把关：放行 9 条、拒绝 1 条（规则 9、模型 0、你 1、超时 0、出错 0）；被拒的：git push",
    "==== 自动核对 ====",
    "本次改动 1 个文件：src/a.ts",
    "核对结果：通过",
    runFoot,
  ].join("\n");
  const parsed = parseDispatch(out)!;
  assert.equal(parsed.agent, "server/antigravity");
  assert.equal(parsed.device, "laptop");
  assert.equal(parsed.exec, "antigravity");
  assert.equal(parsed.conclusion, "改好了，测试 5 个都过。\n\n---\n状态：完成\n把关：放行 9 条、拒绝 1 条（规则 9、模型 0、你 1、超时 0、出错 0）；被拒的：git push");
  assert.equal(parsed.verdict, "pass");
});

test("派活核对有问题：范围外的改动、重跑的命令失败都算进自动核对；不逐条把关时执行器的末尾输出不算结论", () => {
  const out = [
    `[14:02:11] 在 laptop 上运行 chatgpt（可写，gpt-6.1-sol），派活编号 ${RUN_ID}，日志 .cc/chatgpt.log`,
    "[14:07:11] 结束，用时 300 秒，退出码 0",
    "ChatGPT 的最后几行输出",
    "==== 结论 ====",
    "改好了。",
    "==== 自动核对 ====",
    "本次改动 2 个文件：src/a.ts、src/other.ts",
    "✗ 范围外的改动（并行运行时也可能是另一个任务改的）：",
    "  src/other.ts",
    "重跑任务单「完成后运行」的命令（以这里的结果为准，不只看执行器的汇报）：",
    "$ npm test",
    "✗ 退出码 1，用时 12 秒",
    "核对结果：有问题，见上面的 ✗",
    runFoot,
  ].join("\n");
  const parsed = parseDispatch(out)!;
  assert.equal(parsed.verdict, "problems");
  assert.equal(parsed.conclusion, "改好了。");
  assert.equal(parsed.check, "本次改动 2 个文件：src/a.ts、src/other.ts\n✗ 范围外的改动（并行运行时也可能是另一个任务改的）：\n  src/other.ts\n重跑任务单「完成后运行」的命令（以这里的结果为准，不只看执行器的汇报）：\n$ npm test\n✗ 退出码 1，用时 12 秒");
});

test("设备离线时排进队列：认出那句话和派活编号；不是派活的输出返回 null", () => {
  const queued = `laptop 离线，这次没跑：已排队，派活编号 ${RUN_ID}。设备上线后由 botd 派给 laptop/chatgpt，结果写进 cchub bot 视图的“派活”对话；12-16 22:00（北京时间） 前没上线就作废。撤销：cc-agents queue drop ${RUN_ID}`;
  assert.deepEqual(parseDispatch(queued), { id: RUN_ID, device: "laptop", queued });
  assert.equal(parseDispatch(talkOutput), null);
  assert.equal(parseDispatch("Exit code 1\n找不到任务文件 .cc/t.md（相对项目根目录）"), null);
});

const RUN: ExecCall = { kind: "dispatch", targets: ["chatgpt"], mode: "ro", file: ".cc/t.md" };
const ASK: ExecCall = { kind: "talk", targets: ["auto"], file: "/tmp/q.md" };
const OUT_PATH = "/tmp/claude-0/-mnt-laptop-d-app/0b5a2c1e/tasks/b1x2y3z4.output";
const BG = `Command running in background with ID: b1x2y3z4. Output is being written to: ${OUT_PATH}. You will be notified when it completes. To check interim output, use Read on that file path.`;
const MOVED = `Command did not complete within its 120s timeout and was moved to the background (ID: b1x2y3z4). Output is being written to: ${OUT_PATH} You will be notified when it completes.`;

test("还没结果：有审批卡片等着是“等你批准”；这一轮在进行是在做（带开始时间读秒），已经结束了是“没有结果”", () => {
  assert.deepEqual(execState(ASK, {}, { asking: true, live: true }), { status: "approval", label: "等你批准" });
  assert.deepEqual(execState(RUN, {}, { live: true, task: { status: "running", startedAt: 1000, backgrounded: false } }), { status: "running", label: "在做", since: 1000 });
  assert.deepEqual(execState(ASK, {}, { live: true }), { status: "running", label: "在问" });
  assert.deepEqual(execState(RUN, {}, { live: false }), { status: "unknown", label: "没有结果" });
});

test("被钩子拦下写理由；你没批准、你回了话、被中断各自写对", () => {
  assert.deepEqual(execState(ASK, { isError: true, result: "PreToolUse:Bash hook error: 这个对话的「协同」关着：要讨论请用户在消息里点名" }),
    { status: "blocked", label: "被拦下", reason: "这个对话的「协同」关着：要讨论请用户在消息里点名" });
  assert.deepEqual(execState(RUN, { isError: true, result: "PreToolUse:Bash hook error: [python3 ~/.claude/hooks/dispatch-gate.py]: 今天已经派了 20 次" }),
    { status: "blocked", label: "被拦下", reason: "今天已经派了 20 次" });
  assert.deepEqual(execState(RUN, { isError: true, result: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed." }),
    { status: "declined", label: "没批准" });
  assert.deepEqual(execState(ASK, { isError: true, result: "用户没有选选项，而是回复：先别问了，我自己看" }), { status: "declined", label: "没批准", reason: "你回复：先别问了，我自己看" });
  assert.deepEqual(execState(RUN, { isError: true, result: "The user doesn't want to proceed with this tool use. Correction to the text above: this call was stopped while running, not refused before it ran." }),
    { status: "cancelled", label: "中断了" });
});

test("前台跑完按退出码：0 做完 / 答了，3 核对有问题，4 排队，130 中断，讨论 1 是都没答出来，别的失败写第一行原因", () => {
  assert.deepEqual(execState(ASK, { result: talkOutput }), { status: "done", label: "答了", output: talkOutput });
  assert.deepEqual(execState(RUN, { isError: true, result: "Exit code 3\n==== 结论 ====\n改好了" }), { status: "problems", label: "核对有问题", output: "==== 结论 ====\n改好了" });
  assert.deepEqual(execState(RUN, { isError: true, result: "Exit code 4\nlaptop 离线，这次没跑：已排队" }), { status: "queued", label: "排队", output: "laptop 离线，这次没跑：已排队" });
  assert.deepEqual(execState(RUN, { isError: true, result: "Exit code 130\n" }), { status: "cancelled", label: "中断了", output: "" });
  const none = `讨论 ${TALK_ID} 第 1 轮：问 laptop/grok（按写的）\n\n==== laptop/grok（默认模型） ✗ 没登录 ====\n\n${talkFooter}`;
  assert.deepEqual(execState(ASK, { isError: true, result: `Exit code 1\n${none}` }), { status: "failed", label: "都没答出来", output: none });
  assert.deepEqual(execState(RUN, { isError: true, result: "Exit code 1\n\n找不到任务文件 .cc/t.md（相对项目根目录）" }),
    { status: "failed", label: "失败", reason: "找不到任务文件 .cc/t.md（相对项目根目录）", output: "\n找不到任务文件 .cc/t.md（相对项目根目录）" });
});

// agent-config 的 server/lib/cc_models.py `menu`：Claude 没写用哪个模型，cc-exec 什么都没发，把能选的列给它。
const UNSENT = "cc-exec: 这次什么都没发出去：没写用哪个模型。用哪个由你按这次的任务挑（用户定的：不自动用官方默认，要用它也得是你挑的）。在刚才的命令里写上 -m <模型>，重发。\nlaptop/chatgpt 能选的：\n- m-big：难活\n- m-small：小活";

test("没写用哪个模型、什么都没发的那次（12-22）不是失败：写缺什么；后面接了管道、转到后台的一样", () => {
  assert.deepEqual(execState(RUN, { isError: true, result: `Exit code 2\n${UNSENT}` }), { status: "unsent", label: "没发", reason: "没写用哪个模型", output: UNSENT });
  assert.equal(execState(ASK, { result: UNSENT }).status, "unsent");
  const inBackground = { task: { status: "failed" as const, summary: 'Background command "派活" failed with exit code 2', backgrounded: true }, output: UNSENT };
  assert.deepEqual(execState(RUN, { result: BG }, inBackground), { status: "unsent", label: "没发", outputPath: OUT_PATH });
});

test("转到后台跑的看后台任务：在跑读秒、结束了按 summary 里的退出码、停掉算中断；没有任务信息时（子任务记录）只说转到后台了", () => {
  assert.deepEqual(execState(RUN, { result: BG }, { live: true, task: { status: "running", startedAt: 2000, backgrounded: true } }),
    { status: "running", label: "在做", since: 2000, outputPath: OUT_PATH });
  assert.deepEqual(execState(RUN, { result: MOVED }, { task: { status: "failed", summary: 'Background command "派 ChatGPT 查调用" failed with exit code 3', backgrounded: true, outputFile: OUT_PATH } }),
    { status: "problems", label: "核对有问题", outputPath: OUT_PATH });
  assert.deepEqual(execState(ASK, { result: BG }, { task: { status: "completed", summary: 'Background command "问几家" completed (exit code 0)', backgrounded: true } }),
    { status: "done", label: "答了", outputPath: OUT_PATH });
  assert.deepEqual(execState(RUN, { result: BG }, { task: { status: "stopped", backgrounded: true } }), { status: "cancelled", label: "中断了", outputPath: OUT_PATH });
  assert.deepEqual(execState(RUN, { result: BG }), { status: "background", label: "转到后台跑了", outputPath: OUT_PATH });
});

const tool = (id: string, name: string, input: Record<string, unknown>, result = "ok"): ToolItem => ({ kind: "tool", id, name, input, result, children: 0 });
const bashExec = (id: string, command: string) => tool(id, "Bash", { command });

test("标题取对话里写任务单的那一步（Write）的第一行，同一个文件写过几次取这次调用之前最近的一次", () => {
  const call = bashExec("b1", "cc-exec run chatgpt ro .cc/task.md");
  const items: Item[] = [
    tool("w0", "Write", { file_path: "/mnt/laptop/d/app/.cc/task.md", content: "# 旧任务" }),
    tool("w1", "Write", { file_path: "/mnt/laptop/d/app/.cc/task.md", content: "\n# 查一下哪些地方调用了 saveDraft\n\n范围：src/" }),
    call,
    tool("w2", "Write", { file_path: "/mnt/laptop/d/app/.cc/task.md", content: "# 之后才写的" }),
  ];
  assert.equal(execTitle(items, call, execCall(String(call.input.command))!), "查一下哪些地方调用了 saveDraft");
});

test("标题也认命令里 cat > 文件 <<EOF 写的问题；找不到写文件的那一步就用文件名；追问前面加“追问：”；太长的截断", () => {
  const same = bashExec("b2", "cat > /tmp/q.md <<'EOF'\n\n存会话用 SQLite 还是按文件？\n背景：……\nEOF\ncc-exec ask auto /tmp/q.md");
  assert.equal(execTitle([same], same, execCall(String(same.input.command))!), "存会话用 SQLite 还是按文件？");
  const write = bashExec("b3", "cat <<EOF > q2.md\n那 SQLite 的文件放哪？\nEOF");
  const follow = bashExec("b4", "cc-exec ask auto q2.md --follow t-20261214-071751-ad79e6");
  assert.equal(execTitle([write, follow], follow, execCall(String(follow.input.command))!), "追问：那 SQLite 的文件放哪？");
  const lonely = bashExec("b5", "cc-exec run chatgpt rw .cc/fix-login.md");
  assert.equal(execTitle([lonely], lonely, execCall(String(lonely.input.command))!), "fix-login.md");
  const long = tool("w3", "Write", { file_path: "/tmp/long.md", content: "很".repeat(100) });
  const ask = bashExec("b6", "cc-exec ask laptop/grok /tmp/long.md");
  assert.equal(execTitle([long, ask], ask, execCall(String(ask.input.command))!), "很".repeat(80) + "…");
});

// ---- 独立审查后补的（12-15） ----

test("命令用 \\ 换行续写、参数带引号和空格也认得", () => {
  assert.deepEqual(execCall("cc-exec run chatgpt ro \\\n  .cc/t.md -m gpt-6.1-sol"), { kind: "dispatch", targets: ["chatgpt"], mode: "ro", file: ".cc/t.md" });
  assert.deepEqual(execCall("cc-exec ask auto q.md \\\n  --follow t-20261214-071751-ad79e6"), { kind: "talk", targets: ["auto"], file: "q.md", follow: "t-20261214-071751-ad79e6" });
  assert.deepEqual(execCall('cc-exec run chatgpt rw .cc/t.md -t "my tag"'), { kind: "dispatch", targets: ["chatgpt"], mode: "rw", file: ".cc/t.md" });
  assert.deepEqual(execCall("cc-exec ask laptop/grok '问题 草稿.md'"), { kind: "talk", targets: ["laptop/grok"], file: "问题 草稿.md" });
});

test("你在卡片下面回的话里带 interrupted 也是没批准；讨论退出码 1 但不是讨论的输出（读不了问题文件等）写失败", () => {
  assert.deepEqual(execState(ASK, { isError: true, result: "用户没有选选项，而是回复：别被 interrupted 吓到，接着问" }), { status: "declined", label: "没批准", reason: "你回复：别被 interrupted 吓到，接着问" });
  const bad = "cc-exec: 读不了问题文件 q.md：[Errno 2] No such file or directory: 'q.md'";
  assert.deepEqual(execState(ASK, { isError: true, result: `Exit code 1\n${bad}` }), { status: "failed", label: "失败", reason: bad, output: bad });
  assert.deepEqual(execState(ASK, { result: BG }, { task: { status: "failed", summary: 'Background command "问几家" failed with exit code 1', backgrounded: true } }), { status: "failed", label: "失败", outputPath: OUT_PATH });
});

test("命令后面接了管道（| tail）退出码变成 0：按输出补判核对有问题、排队、都没答出来；后台的读到输出后也补判", () => {
  const problems = `[14:02:11] 在 laptop 上运行 chatgpt（可写，gpt-6.1-sol），派活编号 ${RUN_ID}，日志 .cc/chatgpt.log\n==== 结论 ====\n改好了\n==== 自动核对 ====\n✗ 范围外的改动\n核对结果：有问题，见上面的 ✗`;
  assert.equal(execState(RUN, { result: problems }).status, "problems");
  assert.equal(execState(RUN, { result: `laptop 离线，这次没跑：已排队，派活编号 ${RUN_ID}。设备上线后由 botd 派给 laptop/chatgpt` }).status, "queued");
  const none = `讨论 ${TALK_ID} 第 1 轮：问 laptop/grok（按写的）\n\n==== laptop/grok（默认模型） ✗ 没登录 ====\n\n${talkFooter}`;
  assert.deepEqual(execState(ASK, { result: none }), { status: "failed", label: "都没答出来", output: none });
  assert.deepEqual(execState(RUN, { result: BG }, { task: { status: "completed", summary: 'Background command "派活" completed (exit code 0)', backgrounded: true }, output: problems }),
    { status: "problems", label: "核对有问题", outputPath: OUT_PATH });
});

test("这一轮在进行时，还在跑的调用才算在做：看它自己的任务（进程结束时被标成停了），没有任务事件的看后面有没有一轮结束的标记；中途插进来的话不影响", () => {
  const thread = newThread();
  const pending = (id: string, command: string) => ({ ...bashExec(id, command), result: undefined });
  const killed = pending("killed", "cc-exec ask auto q.md");
  const ended = pending("ended", "cc-exec ask auto q2.md");
  const now = pending("now", "cc-exec run chatgpt ro .cc/t.md");
  thread.items.push(
    { kind: "user", id: "u1", text: "问问" }, killed,
    { kind: "user", id: "u2", text: "再问" }, ended, { kind: "turn", id: "r2" },
    { kind: "user", id: "u3", text: "派个活" }, now, { kind: "user", id: "u4", text: "中途插一句：顺便看看测试" },
  );
  thread.phase = "tool";
  thread.tasks.set("b0", { id: "b0", backgrounded: false, status: "stopped", toolUseId: "killed" });
  thread.tasks.set("b1", { id: "b1", backgrounded: false, status: "running", toolUseId: "now", startedAt: 5000 });
  assert.deepEqual(execState(ASK, killed, execContext(thread, killed)), { status: "unknown", label: "没有结果" });
  assert.deepEqual(execState(ASK, ended, execContext(thread, ended)), { status: "unknown", label: "没有结果" });
  assert.deepEqual(execState(RUN, now, execContext(thread, now)), { status: "running", label: "在做", since: 5000 });
  thread.asks.set("r1", { requestId: "r1", toolUseId: "now", kind: "approval", toolName: "Bash", input: {}, questions: [], sent: false });
  assert.equal(execState(RUN, now, execContext(thread, now)).status, "approval");
});

test("后面接了管道（| tail）退出码是 0、输出却不是讨论或派活的结果（cc-exec 报错）：算失败、写第一行原因，不能写“答了”（12-16 实测）", () => {
  const bad = "cc-exec: 读不了问题文件 /tmp/ask-test/q.md：[Errno 2] No such file or directory: '/tmp/ask-test/q.md'";
  assert.deepEqual(execState(ASK, { result: bad }), { status: "failed", label: "失败", reason: bad, output: bad });
  assert.deepEqual(execState(RUN, { result: `找不到任务文件 .cc/t.md（相对项目根目录）` }),
    { status: "failed", label: "失败", reason: "找不到任务文件 .cc/t.md（相对项目根目录）", output: "找不到任务文件 .cc/t.md（相对项目根目录）" });
  assert.equal(execState(ASK, { result: "" }).status, "done", "什么都没输出的照旧按退出码");
});

test("后面接了 | head、结尾被截掉的成功输出：开头认得出（讨论第几轮那一行、派活开始那一行）就按结果认，不算失败", () => {
  const talkHead = talkOutput.split("\n").slice(0, 5).join("\n");
  assert.notEqual(execState(ASK, { result: talkHead }).status, "failed");
  const runHead = [
    "项目归属：你自己的",
    `[06:10:02] 在 laptop 上运行 antigravity（在服务器的沙箱里，权限档可改，请示和电脑上的命令逐条把关，它的默认模型），派活编号 ${RUN_ID}，日志 .cc/antigravity.log`,
  ].join("\n");
  assert.notEqual(execState(RUN, { result: runHead }).status, "failed");
});

test("改智能体设置那一步（cc-agents set / memory / unlock / revert）：输出里每一行带 said 的就是改成了一项；试算、报错、别的命令都不算", () => {
  const run = (command: string, result?: string) => changesOf({ name: "Bash", input: { command }, result });
  const tier = '{"ok": true, "path": "agents.laptop/chatgpt.tier", "value": "read", "said": "项目只能看，不能改"}';
  const note = '{"ok": true, "key": "laptop/chatgpt", "memory": [{"text": "大活先拆开再派", "at": "2026-12-23T02:00:00Z", "from": "user"}], "said": "记住：大活先拆开再派"}';
  assert.deepEqual(run(`cc-agents set agents.laptop/chatgpt.tier '"read"' --why '别让它改代码' && cc-agents memory laptop/chatgpt add '大活先拆开再派'`, `${tier}\n${note}\n`), [
    { said: "项目只能看，不能改", what: "agents.laptop/chatgpt.tier", undo: false },
    { said: "记住：大活先拆开再派", what: "记忆：大活先拆开再派", undo: false },
  ]);
  assert.deepEqual(run("cc-agents revert laptop/chatgpt --why '刚才那个不要了'", '{"ok": true, "path": "agents.laptop/chatgpt.tier", "value": "write", "said": "可以改代码"}'),
    [{ said: "可以改代码", what: "agents.laptop/chatgpt.tier", undo: true }], "revert 的输出和 set 一样，看命令才知道是改回");
  assert.deepEqual(run("cc-agents memory laptop/chatgpt drop 拆开", '{"ok": true, "key": "laptop/chatgpt", "memory": [], "said": "忘掉：大活先拆开再派"}'),
    [{ said: "忘掉：大活先拆开再派", what: "记忆：大活先拆开再派", undo: true }]);
  assert.deepEqual(run("cc-agents unlock laptop/chatgpt model", '{"ok": true, "key": "laptop/chatgpt", "locked": [], "said": "模型由 Claude 自己选"}'),
    [{ said: "模型由 Claude 自己选", what: "模型由 Claude 自己选", undo: false }], "交回去的输出不带是哪一项");
  assert.deepEqual(run(`cc-agents set agents.laptop/chatgpt.tier '"full"' --dry-run`, '{"ok": true, "dry": true, "key": "laptop/chatgpt", "field": "tier", "value": "full", "said": "做什么都不用先问", "ask": true}'), [], "试算不是改了");
  assert.deepEqual(run(`cc-agents set agents.laptop/chatgpt.tier '"most"'`, 'cc-agents: laptop/chatgpt.tier 不能设成 "most"'), []);
  assert.deepEqual(run("cc-agents set agents.laptop/chatgpt.company true"), [], "还没跑完");
  assert.deepEqual(run("cat log.jsonl", tier), [], "别的命令打印出来的不算");
});
