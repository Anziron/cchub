// 群聊式显示（12-16「协同」放开权限轮 2，设计仓库 plans/agents-open.md）：有别家参与的对话里，别家每次的话单独一条
// （讨论各家的回答、派活的结论、请示卡片），Claude 的话前面标 Claude；普通对话不变。输出照 agent-config 的 cc-exec 写。
// 运行：cd web && node --test test/groupChat.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Approval } from "../src/agents.ts";
import { groupEntries, isGroupThread, pendingText, resultParts, type GroupEntry } from "../src/groupChat.ts";
import type { Ask } from "../src/model.ts";
import { groupTools, newThread, type Item, type ToolItem } from "../src/model.ts";

const tool = (id: string, name: string, input: Record<string, unknown>, result?: string, isError = false): ToolItem =>
  ({ kind: "tool", id, name, input, ...(result !== undefined ? { result } : {}), ...(isError ? { isError } : {}), children: 0 });
const bash = (id: string, command: string, result?: string, isError = false) => tool(id, "Bash", { command }, result, isError);
const user = (id: string, text: string): Item => ({ kind: "user", id, text });
const text = (id: string, body: string): Item => ({ kind: "text", id, text: body, live: false });

const TALK_ID = "t-20261216-061502-4c9e1a";
const talkOut = [
  `讨论 ${TALK_ID} 第 1 轮：问 laptop/chatgpt、server/antigravity（自动挑的：能讨论的每种一台）`,
  "",
  "==== laptop/chatgpt（gpt-6.1-sol / medium），用时 18 秒 ====",
  "按会话分文件。",
  "",
  "==== server/antigravity（默认模型） ✗ 超过 20 分钟没答完 ====",
  "",
  `讨论编号 ${TALK_ID}。追问：把新问题写进文件，cc-exec ask auto <文件> --follow ${TALK_ID}；各家原话：cc-agents talk get ${TALK_ID}`,
].join("\n");

const RUN_ID = "20261216-062005-7d1f0b";
const runOut = [
  "项目归属：你自己的",
  `[06:20:05] 在 laptop 上运行 antigravity（在服务器的沙箱里，权限档可改，请示和电脑上的命令逐条把关，它的默认模型），派活编号 ${RUN_ID}，日志 .cc/antigravity.log`,
  "[06:24:05] 结束，用时 240 秒，退出码 0",
  "==== 结论 ====",
  "抽成了 retry()，测试 5 个都过。",
  "==== 自动核对 ====",
  "本次改动 2 个文件：src/http.ts、src/retry.ts",
  "核对结果：通过",
  `派活编号 ${RUN_ID}：审查完运行 cc-exec review ${RUN_ID} pass|fail [说明]`,
].join("\n");

const approval = (extra: Partial<Approval> = {}): Approval => ({
  id: "a-20261216-062130-0f1e2d", created: "2026-12-16T06:21:30Z", expires: "2026-12-16T06:31:30Z", status: "pending", agent: "server/antigravity",
  run: RUN_ID, session: "s1", project: "", where: "device", what: "git push origin main", why: "往外发东西", category: "", by: "", decided_at: "", ...extra,
});

/** 只看每条是什么、谁说的、前面标不标 Claude：块写条目 id，收起的一段写 fold(里面各部分的 id)，别家的写是谁。 */
function shape(entries: GroupEntry[]): string[] {
  return entries.map((e) => {
    switch (e.kind) {
      case "block": {
        const id = e.block.kind === "tools" ? e.block.id : e.block.item.id;
        return `${e.head ? "Claude> " : ""}${id}`;
      }
      case "process":
        return `${e.head ? "Claude> " : ""}fold(${e.parts.map((p) => (p.kind === "call" ? p.tool.id : p.block.kind === "tools" ? p.block.id : p.block.item.id)).join(",")})`;
      case "answer":
        return `answer ${e.agent}`;
      case "result":
        return `result ${e.agent}`;
      case "request":
        return `request ${e.approval.id}`;
      case "change":
        return `${e.head ? "Claude> " : ""}✓ ${e.said}${e.undone ? "（已改回）" : ""}`;
    }
  });
}

function entries(items: Item[], extra: { approvals?: Approval[]; output?: (path: string) => string | undefined; phase?: "idle" | "tool"; quiet?: boolean } = {}) {
  const thread = newThread();
  thread.items.push(...items);
  thread.phase = extra.phase ?? "idle";
  return groupEntries(groupTools(thread.items), { thread, approvals: extra.approvals ?? [], output: extra.output, quiet: extra.quiet });
}

test("有一次认得出的派活或讨论才算群聊；普通对话、只在文字里提到 cc-exec 的不算", () => {
  assert.equal(isGroupThread([user("u1", "问问"), bash("b1", "cc-exec ask auto q.md", talkOut)]), true);
  assert.equal(isGroupThread([user("u1", "看看"), bash("b1", "rg -n 'cc-exec ask' notes.md", "notes.md:3:cc-exec ask"), text("t1", "cc-exec ask 怎么用")]), false);
  assert.equal(isGroupThread([]), false);
});

test("Claude 那一段前面标 Claude：用户消息、别家的话之后的第一样东西；一轮结束这类系统行不标、也不打断；开头的话照常显示，后面的工具和派活收成一行", () => {
  const items: Item[] = [
    user("u1", "问问别家怎么存会话"),
    text("t1", "我问两家。"),
    tool("w1", "Write", { file_path: "/x/.cc/q.md", content: "# 存会话用什么" }, "ok"),
    tool("w2", "Read", { file_path: "/x/a.ts" }, "…"),
    bash("ask", "cc-exec ask auto .cc/q.md", talkOut),
    text("t2", "ChatGPT 选按文件，Antigravity 没答完。"),
    { kind: "turn", id: "r1", durationMs: 1000 },
    user("u2", "那就按文件"),
    { kind: "notice", id: "n1", text: "已切换模型" },
    text("t3", "好。"),
  ];
  assert.deepEqual(shape(entries(items)), [
    "u1", "Claude> t1", "fold(g-w1,ask)", "answer laptop/chatgpt", "answer server/antigravity", "Claude> t2", "r1", "u2", "n1", "Claude> t3",
  ]);
});

test("答完的提问在原位算你说的话：把 Claude 收起的过程分成前后两行，后面的第一样东西再标 Claude；还在等的提问只有卡片", () => {
  const question = { questions: [{ question: "现在登录吗？", header: "登录", options: [{ label: "现在登录" }] }] };
  const items: Item[] = [
    user("u1", "问问别家，再帮我登录"),
    bash("ask", "cc-exec ask auto .cc/q.md", talkOut),
    text("t1", "先装上。"),
    tool("w1", "Bash", { command: "ls" }, "ok"),
    { ...tool("q1", "AskUserQuestion", question, "Your questions have been answered: …"), answers: { "现在登录吗？": "现在登录" } },
    tool("w2", "Bash", { command: "ls" }, "ok"),
    tool("q2", "AskUserQuestion", question),
  ];
  assert.deepEqual(shape(entries(items)), [
    "u1", "Claude> fold(ask)", "answer laptop/chatgpt", "answer server/antigravity", "Claude> t1", "fold(w1)", "q1", "Claude> fold(w2)",
  ]);
});

test("派活、讨论是 Claude 在这一段里做的第一件事时，收起的那一行前面标 Claude", () => {
  assert.deepEqual(shape(entries([user("u1", "派个活"), bash("run", "cc-exec run antigravity .cc/t.md", runOut)])), ["u1", "Claude> fold(run)", "result server/antigravity"]);
});

test("讨论：每家一条，带模型、用时；没答出来的写原因", () => {
  const got = entries([user("u1", "问问"), bash("ask", "cc-exec ask auto .cc/q.md", talkOut)]);
  const answers = got.filter((e) => e.kind === "answer");
  assert.deepEqual(answers.map((a) => a.kind === "answer" && [a.agent, a.model, a.seconds, a.error, a.text]), [
    ["laptop/chatgpt", "gpt-6.1-sol / medium", 18, undefined, "按会话分文件。"],
    ["server/antigravity", "默认模型", undefined, "超过 20 分钟没答完", ""],
  ]);
  const fold = got.find((e) => e.kind === "process");
  const call = fold?.kind === "process" ? fold.parts[0] : undefined;
  assert.ok(call && call.kind === "call" && call.state.status === "done" && call.raw === null);
});

test("派活：结论单独一条（谁做的照输出，服务器上的写 server/<种类>）；请示按派活编号放在那一行和结论之间", () => {
  const decided = approval({ id: "a-20261216-062200-aaaaaa", created: "2026-12-16T06:22:00Z", status: "denied", by: "ui", decided_at: "2026-12-16T06:22:20Z" });
  const got = entries([user("u1", "派个活"), bash("run", "cc-exec run gemini .cc/t.md", runOut)], { approvals: [decided, approval()] });
  assert.deepEqual(shape(got), ["u1", "Claude> fold(run)", "request a-20261216-062130-0f1e2d", "request a-20261216-062200-aaaaaa", "result server/antigravity"]);
  const result = got.at(-1)!;
  assert.ok(result.kind === "result" && result.run.conclusion === "抽成了 retry()，测试 5 个都过。" && result.run.verdict === "pass");
});

test("还在跑的派活（前台，还没有输出）：这个对话里对不上编号的请示放在它后面，等你点的和它开始后定了的都放；更早定了的、没在跑的不放", () => {
  const running = bash("run", "cc-exec run antigravity .cc/t.md");
  const thread = newThread();
  thread.items.push(user("u1", "派个活"), running);
  thread.phase = "tool";
  thread.tasks.set("b1", { id: "b1", backgrounded: false, status: "running", toolUseId: "run", startedAt: Date.parse("2026-12-16T06:20:00Z") });
  const old = approval({ id: "a-20261216-050000-cccccc", run: "20261216-045900-000000", created: "2026-12-16T05:00:00Z", status: "expired", by: "timeout" });
  const now = approval({ run: "20261216-062005-7d1f0b" });
  const earlier = approval({ id: "a-20261216-062100-dddddd", created: "2026-12-16T06:21:00Z", status: "allowed", by: "ui" });
  const got = groupEntries(groupTools(thread.items), { thread, approvals: [now, earlier, old] });
  assert.deepEqual(shape(got), ["u1", "Claude> fold(run)", "request a-20261216-062100-dddddd", "request a-20261216-062130-0f1e2d"]);
  const fold = got[1]!;
  assert.ok(fold.kind === "process" && fold.parts[0]!.kind === "call" && fold.parts[0]!.state.status === "running");
});

test("没有在跑的：对不上编号、已经定了的请示不显示（旧的、对话里看不到的那次）", () => {
  const old = approval({ run: "20261216-000000-000000", status: "expired", by: "timeout" });
  const got = entries([user("u1", "派个活"), bash("run", "cc-exec run antigravity .cc/t.md", runOut)], { approvals: [old] });
  assert.deepEqual(shape(got), ["u1", "Claude> fold(run)", "result server/antigravity"]);
});

test("被拦下、失败写原因；排队写那一句；输出认不出的留原文（照旧能展开看），都没有别家的条", () => {
  const blocked = bash("b1", "cc-exec run antigravity .cc/t.md", "PreToolUse:Bash hook error: 这个对话的「协同」关着：要派活请用户在消息里点名", true);
  const queued = bash("b2", "cc-exec run chatgpt ro .cc/t.md", "Exit code 4\nlaptop 离线，这次没跑：已排队，派活编号 20261216-063000-0a9b3c。设备上线后由 botd 派给 laptop/chatgpt", true);
  const odd = bash("b3", "cc-exec run antigravity .cc/t.md", "Exit code 1\ncc-exec: 登记表挑了 server/antigravity，可它还没在服务器上配好", true);
  const got = entries([user("u1", "派几个活"), blocked, queued, odd]);
  assert.deepEqual(shape(got), ["u1", "Claude> fold(b1,b2,b3)"]);
  const fold = got[1]!;
  assert.ok(fold.kind === "process");
  const [b1, b2, b3] = fold.parts;
  assert.ok(b1!.kind === "call" && b1.state.status === "blocked" && b1.state.reason === "这个对话的「协同」关着：要派活请用户在消息里点名");
  assert.ok(b2!.kind === "call" && b2.state.status === "queued" && b2.note!.startsWith("laptop 离线，这次没跑：已排队"));
  assert.ok(b3!.kind === "call" && b3.state.status === "failed" && b3.raw === "cc-exec: 登记表挑了 server/antigravity，可它还没在服务器上配好");
});

test("转到后台跑的：读回输出后才有各家的条；还没读到时只有那一行", () => {
  const path = "/tmp/claude-0/-mnt-laptop-d-app/s/tasks/bask01.output";
  const bg = bash("ask", "cc-exec ask auto .cc/q.md", `Command running in background with ID: bask01. Output is being written to: ${path}. You will be notified when it completes.`);
  const thread = newThread();
  thread.items.push(user("u1", "问问"), bg);
  thread.tasks.set("bask01", { id: "bask01", backgrounded: true, status: "completed", toolUseId: "ask", summary: 'Background command "问" completed (exit code 0)', outputFile: path });
  const none = groupEntries(groupTools(thread.items), { thread, approvals: [], output: () => undefined });
  assert.deepEqual(shape(none), ["u1", "Claude> fold(ask)"]);
  const fold = none[1]!;
  assert.ok(fold.kind === "process" && fold.parts[0]!.kind === "call" && fold.parts[0]!.state.outputPath === path);
  const read = groupEntries(groupTools(thread.items), { thread, approvals: [], output: (p) => (p === path ? talkOut : undefined) });
  assert.deepEqual(shape(read), ["u1", "Claude> fold(ask)", "answer laptop/chatgpt", "answer server/antigravity"]);
});

test("12-15 的旧派活（设备上的 ChatGPT，那时代号是 codex）照样认：结论单独一条，谁做的写那台设备的 ChatGPT", () => {
  const old = [
    "[13:20:05] 在 laptop 上运行 codex（可写，gpt-6.1-sol），派活编号 20261215-132005-7d1f0b，日志 .cc/codex.log",
    "[13:25:17] 结束，用时 312 秒，退出码 0",
    "==== 结论 ====",
    "改好了。",
    "==== 自动核对 ====",
    "✗ 范围外的改动",
    "核对结果：有问题，见上面的 ✗",
  ].join("\n");
  const got = entries([user("u1", "派活"), bash("fix", "cc-exec run codex rw .cc/t.md", `Exit code 3\n${old}`, true)]);
  assert.deepEqual(shape(got), ["u1", "Claude> fold(fix)", "result laptop/chatgpt"]);
  const fold = got[1]!;
  assert.ok(fold.kind === "process" && fold.parts[0]!.kind === "call" && fold.parts[0]!.state.status === "problems");
});

test("派活结论：它的汇报和服务器加在后面的状态、把关统计（--- 隔开）分开，统计一行一条；没有分隔的整段都是汇报", () => {
  assert.deepEqual(resultParts("改好了。\n\n两处都换了。\n\n---\n状态：完成\n把关：放行 9 条、拒绝 1 条\n✗ 结论和日志没传回设备"), {
    report: "改好了。\n\n两处都换了。", notes: ["状态：完成", "把关：放行 9 条、拒绝 1 条", "✗ 结论和日志没传回设备"],
  });
  assert.deepEqual(resultParts("查到三处调用。\n\n---\n下面是附录"), { report: "查到三处调用。\n\n---\n下面是附录", notes: [] });
  assert.deepEqual(resultParts("改好了。"), { report: "改好了。", notes: [] });
});

test("输入框上面那行：这个对话有等你点的请示时说“等你批准：谁要做什么”（取最早的、没过期的；命令太长截断）", () => {
  const now = Date.parse("2026-12-16T06:25:00Z");
  const list = [
    approval({ id: "a-20261216-062400-cccccc", created: "2026-12-16T06:24:00Z", expires: "2026-12-16T06:34:00Z", where: "box", what: "curl -sS https://example.com/x" }),
    approval({ id: "a-20261216-062130-0f1e2d", created: "2026-12-16T06:21:30Z", expires: "2026-12-16T06:31:30Z" }),
    approval({ id: "a-20261216-061000-dddddd", created: "2026-12-16T06:10:00Z", expires: "2026-12-16T06:20:00Z" }),
    approval({ id: "a-20261216-062000-eeeeee", status: "allowed", by: "ui" }),
  ];
  assert.equal(pendingText(list, now), "等你批准：Antigravity 要在电脑上执行 git push origin main");
  assert.equal(pendingText(list.slice(0, 1), now), "等你批准：Antigravity 要在服务器的沙箱里做 curl -sS https://example.com/x");
  assert.equal(pendingText([approval({ what: "x".repeat(100) })], now), `等你批准：Antigravity 要在电脑上执行 ${"x".repeat(60)}…`);
  assert.equal(pendingText(list.slice(2), now), null);
});

// ---- 独立审查后补的（12-16） ----

test("没有在跑的派活、讨论时：对不上编号、还在等你点的请示放在最后一次派活或讨论后面（不让它看不见）；已经定了的对不上的照旧不显示", () => {
  const odd = bash("odd", "cc-exec run antigravity .cc/t.md", "Exit code 1\ncc-exec: 结论和日志没传回设备", true);
  const pending = approval({ run: "20261216-062005-ffffff" });
  const decided = approval({ id: "a-20261216-062200-aaaaaa", run: "20261216-062005-ffffff", status: "denied", by: "ui" });
  assert.deepEqual(shape(entries([user("u1", "派个活"), odd], { approvals: [pending, decided] })), ["u1", "Claude> fold(odd)", "request a-20261216-062130-0f1e2d"]);
});

test("讨论的请示按讨论编号对上（派活记录是 <讨论编号>-<轮>-<序号>），只认编号后面接“-”的", () => {
  const ask = bash("ask", "cc-exec ask auto .cc/q.md", talkOut);
  const mine = approval({ run: `${TALK_ID}-1-2`, status: "allowed", by: "ui" });
  const other = approval({ id: "a-20261216-062200-aaaaaa", run: `${TALK_ID}0-1-1`, status: "allowed", by: "ui" });
  assert.deepEqual(shape(entries([user("u1", "问问"), ask], { approvals: [mine, other] })).filter((s) => s.startsWith("request")), ["request a-20261216-062130-0f1e2d"]);
});

// ---- 12-16 返工：用户看参考后定“像群聊、所有人一个样子；过程整轮收成一行、点开才看” ----

const ask = (id: string, command: string, result: string, isError = false) => bash(id, command, result, isError);

test("Claude 说的每句话都照常显示（12-26 用户定），话和话之间跑的命令、派活和讨论各收成一行；「Claude」只标在这一段最前面，别家的话之后重新标", () => {
  const items: Item[] = [
    user("u1", "测试下协同讨论"),
    text("t0", "我先看一下用法。"),
    bash("d1", "cc-exec detect 2>&1 | head -30", "laptop ChatGPT 已登录"),
    ask("b1", "cc-exec ask grok,gemini /tmp/q.md 2>&1 | tail -60", "PreToolUse:Bash hook error: grok 没有能用的：laptop/grok 停用", true),
    ask("b2", "cc-exec ask gemini /tmp/q.md 2>&1 | tail -60", "cc-exec: 读不了问题文件 /tmp/q.md"),
    bash("l1", "ls -la /tmp/", "total 0"),
    text("t1", "前一条被拦下了，我重新建文件，只问 gemini。"),
    ask("ok", "cc-exec ask gemini /tmp/q.md", talkOut),
    text("t2", "协同讨论能用。"),
  ];
  const got = entries(items);
  assert.deepEqual(shape(got), ["u1", "Claude> t0", "fold(d1,b1,b2,l1)", "t1", "fold(ok)", "answer laptop/chatgpt", "answer server/antigravity", "Claude> t2"]);
  const fold = got[2]!;
  assert.ok(fold.kind === "process");
  assert.equal(fold.summary, "用了 2 个工具，问别家 2 次（1 次被拦下、1 次没成）");
  assert.equal(fold.live, null);
});

test("进展（服务器改写的摘要）还是收着，那一行写上有几条；空白的话不显示，也不把一行拆成两行", () => {
  const progress = (id: string): Item => ({ kind: "progress", id, text: "看了几个文件" });
  const got = entries([user("u1", "问问"), bash("a", "ls", "ok"), progress("p1"), text("t0", "\n"), bash("b", "ls", "ok"), progress("p2"), text("t1", "看完了。"), progress("p3"), progress("p4"), text("t2", "再问。"), ask("a1", "cc-exec ask gemini q.md", talkOut)]);
  assert.deepEqual(shape(got).slice(0, 6), ["u1", "Claude> fold(a,p1,b,p2)", "t1", "fold(p3,p4)", "t2", "fold(a1)"]);
  assert.deepEqual(got.flatMap((e) => (e.kind === "process" ? [e.summary] : [])), ["用了 2 个工具，2 条进展", "2 条进展", "问别家"]);
});

test("没写用哪个模型、没发出去的那次（12-22）只算 Claude 的一步：不算问过，也不算没成", () => {
  const unsent = "Exit code 2\ncc-exec: 这次什么都没发出去：没写用哪个模型。用哪个由你按这次的任务挑。对象写成 server/antigravity:<模型>，重发。\nserver/antigravity 能选的：\n- gemini-helium-<low|high>：日常小活";
  const answered = `讨论 ${TALK_ID} 第 1 轮：问 server/antigravity（按写的）\n\n==== server/antigravity（gemini-helium-high），用时 11 秒 ====\n用 ss。\n\n讨论编号 ${TALK_ID}。`;
  const got = entries([user("u1", "问问"), ask("a0", "cc-exec ask gemini q.md", unsent, true), ask("a1", "cc-exec ask gemini:gemini-helium-high q.md", answered)]);
  const fold = got.find((e) => e.kind === "process");
  assert.ok(fold?.kind === "process");
  assert.equal(fold.summary, "用了 1 个工具，问 Antigravity");
});

test("摘要：只问了一家写它的名字；派活写“派某家干活”；排队的单独计数；只有思考、进展的写“进展”", () => {
  const oneOut = `讨论 ${TALK_ID} 第 1 轮：问 server/antigravity（按写的）\n\n==== server/antigravity（默认模型），用时 11 秒 ====\n用 ss -tulpn。\n\n讨论编号 ${TALK_ID}。`;
  const one = entries([user("u1", "问问"), tool("w1", "Write", { file_path: "/x/q.md", content: "# 问题" }, "ok"), ask("a1", "cc-exec ask gemini q.md", oneOut)]);
  assert.ok(one[1]!.kind === "process" && one[1].summary === "用了 1 个工具，问 Antigravity");
  const runs = entries([user("u1", "派"), ask("r1", "cc-exec run gemini .cc/t.md", "PreToolUse:Bash hook error: 这个对话的「协同」关着", true), ask("r2", "cc-exec run chatgpt ro .cc/t.md", "Exit code 4\nlaptop 离线，这次没跑：已排队，派活编号 20261216-063000-0a9b3c。", true)]);
  assert.ok(runs[1]!.kind === "process" && runs[1].summary === "派活 2 次（1 次被拦下、1 次排队）", runs[1]!.kind === "process" ? runs[1].summary : "");
  const mine = entries([user("u1", "派"), ask("r1", "cc-exec run gemini .cc/t.md", runOut)]);
  assert.ok(mine[1]!.kind === "process" && mine[1].summary === "派 Antigravity 干活");
  const think = entries([user("u1", "想想"), text("t0", "先想一下。"), { kind: "progress", id: "p1", text: "看了几个文件" }, text("t1", "想好了。"), ask("a1", "cc-exec ask gemini q.md", talkOut)]);
  assert.deepEqual(shape(think).slice(0, 5), ["u1", "Claude> t0", "fold(p1)", "t1", "fold(a1)"]);
  const only = entries([user("u1", "想想"), text("t0", "先想一下。"), { kind: "progress", id: "p1", text: "看了几个文件" }, text("t1", "想好了。"), ask("a1", "cc-exec ask gemini q.md", talkOut), text("t2", "好。"), { kind: "progress", id: "p2", text: "整理一下" }, text("t3", "结论。")]);
  const last = only.find((e) => e.kind === "process" && e.parts.some((p) => p.kind === "block" && p.block.kind === "item" && p.block.item.id === "p2"));
  assert.ok(last && last.kind === "process" && last.summary === "进展");
});

test("等你批准的卡片、Claude 的提醒不收进那一行，放在它后面；已经回答过的卡片照旧收着", () => {
  const thread = newThread();
  const pendingAsk = { requestId: "q-open", toolUseId: "run2", kind: "approval", toolName: "Bash", input: {}, questions: [], sent: false } as unknown as Ask;
  const doneAsk = { requestId: "q-done", toolUseId: "run1", kind: "approval", toolName: "Bash", input: {}, questions: [], sent: true } as unknown as Ask;
  thread.asks.set("q-open", pendingAsk);
  thread.asks.set("q-done", doneAsk);
  thread.items.push(
    user("u1", "派两个活"),
    // 卡片在请求到达时才加进来，总在它那一步后面（model.ts 的 addAsk）。
    bash("run1", "rg -n foo src", "src/a.ts:1:foo"),
    { kind: "ask", id: "k1", requestId: "q-done" },
    { kind: "remind", id: "rm1", text: "在电脑上点一下确认", state: "waiting" },
    { ...bash("run2", "cc-exec run chatgpt rw .cc/t.md"), result: undefined },
    { kind: "ask", id: "k2", requestId: "q-open" },
  );
  thread.phase = "tool";
  const got = groupEntries(groupTools(thread.items), { thread, approvals: [] });
  assert.deepEqual(shape(got), ["u1", "Claude> fold(run1,k1,run2)", "rm1", "k2"]);
});

test("提问的卡片答了还留在原位，直到结果回来换成你的气泡：不能一点完就整个不见", () => {
  const thread = newThread();
  thread.asks.set("q1", { requestId: "q1", toolUseId: "qa", kind: "question", toolName: "AskUserQuestion", input: {}, questions: [], sent: true } as unknown as Ask);
  const question = tool("qa", "AskUserQuestion", { questions: [{ question: "放开吗？", header: "权限", options: [] }] });
  thread.items.push(user("u1", "放开"), bash("b1", "ls", "ok"), { ...question, result: undefined }, { kind: "ask", id: "k1", requestId: "q1" });
  thread.phase = "tool";
  assert.deepEqual(shape(groupEntries(groupTools(thread.items), { thread, approvals: [] })), ["u1", "Claude> fold(b1)", "k1"]);
});

test("提醒、改好的那几项排在它那一行后面、下一句话前面，不会挪到后面的话底下", () => {
  const got = entries([
    user("u1", "派个活"), bash("run", "cc-exec run antigravity .cc/t.md", "PreToolUse:Bash hook error: 协同关着", true),
    { kind: "remind", id: "rm1", text: "在电脑上点一下确认", state: "waiting" }, bash("w", "until ok; do sleep 1; done", "ok"), text("t1", "等你点。"), bash("w2", "ls", "ok"), text("t2", "好了。"),
  ]);
  assert.deepEqual(shape(got), ["u1", "Claude> fold(run,w)", "rm1", "t1", "fold(w2)", "t2"]);
});

test("在跑的时候那一行说正在做什么：有在跑的派活、讨论说它，没有就说当前在用的工具", () => {
  const thread = newThread();
  thread.items.push(user("u1", "派活"), tool("w1", "Write", { file_path: "/x/t.md", content: "# 任务" }, "ok"), { ...bash("run", "cc-exec run gemini .cc/t.md"), result: undefined });
  thread.phase = "tool";
  thread.tasks.set("b1", { id: "b1", backgrounded: false, status: "running", toolUseId: "run", startedAt: 1000 });
  const got = groupEntries(groupTools(thread.items), { thread, approvals: [] });
  const fold = got[1]!;
  assert.ok(fold.kind === "process" && fold.live?.kind === "call" && fold.live.entry.tool.id === "run");
  const reading = newThread();
  const r1 = { ...tool("r1", "Read", { file_path: "/x/a.ts" }), result: undefined };
  reading.items.push(user("u1", "看看"), ask("a1", "cc-exec ask gemini q.md", talkOut), text("t1", "我再读一下文件。"), r1);
  reading.phase = "tool";
  reading.activeTool = "r1";
  const now = groupEntries(groupTools(reading.items), { thread: reading, approvals: [] });
  const last = now.at(-1)!;
  assert.ok(last.kind === "process" && last.live?.kind === "tool" && last.live.tool.id === "r1");
});

test("同一家接连说的几条（同一次派活的请示和结论）只有第一条出名字行；换了一家、中间隔着 Claude 的都重新出", () => {
  const decided = approval({ id: "a-20261216-062200-aaaaaa", created: "2026-12-16T06:22:00Z", status: "denied", by: "ui", decided_at: "2026-12-16T06:22:20Z" });
  const got = entries([user("u1", "问问再派"), bash("talk", "cc-exec ask auto .cc/q.md", talkOut), bash("run", "cc-exec run gemini .cc/t.md", runOut)], { approvals: [decided, approval()] });
  assert.deepEqual(got.map((e) => `${shape([e])[0]}${"cont" in e && e.cont ? " +" : ""}`), [
    "u1", "Claude> fold(talk)", "answer laptop/chatgpt", "answer server/antigravity",
    "Claude> fold(run)", "request a-20261216-062130-0f1e2d", "request a-20261216-062200-aaaaaa +", "result server/antigravity +",
  ]);
});

test("收起的那一行：同一段里又来了工具（单个工具变成“用了 N 个工具”一组）时 key 不变，展开着的不会自己合上", () => {
  const read = (id: string) => tool(id, "Read", { file_path: `/p/${id}.ts` }, "内容");
  const keyOf = (got: GroupEntry[]) => got.find((e) => e.kind === "process")?.key;
  const before = entries([user("u1", "看看再问"), read("r0"), bash("talk", "cc-exec ask antigravity .cc/q.md")]);
  const after = entries([user("u1", "看看再问"), read("r0"), read("r1"), bash("talk", "cc-exec ask antigravity .cc/q.md")]);
  assert.ok(keyOf(before));
  assert.equal(keyOf(after), keyOf(before));
});

test("子任务记录（没经过 groupTools，工具一个个是条目）：摘要照样按个数数工具", () => {
  const thread = newThread();
  const items = [user("u1", "看看再问"), tool("r0", "Read", { file_path: "/p/a.ts" }, "x"), tool("r1", "Read", { file_path: "/p/b.ts" }, "y"), bash("talk", "cc-exec ask antigravity .cc/q.md")];
  thread.items.push(...items);
  const got = groupEntries(items.map((item) => ({ kind: "item" as const, item })), { thread });
  const fold = got.find((e) => e.kind === "process");
  assert.equal(fold?.kind === "process" ? fold.summary : "", "用了 2 个工具，问 Antigravity");
});

test("还在跑的派活：这台客户端看到过在等你点的请示，定了以后照样留在它后面（开始时间是第一次看到这次派活的时间，晚打开时比请示还晚；没有任务信息时没有开始时间）", () => {
  const running = bash("run", "cc-exec run antigravity .cc/t.md");
  const thread = newThread();
  thread.items.push(user("u1", "派个活"), running);
  thread.phase = "tool";
  // 派活 06:20 开始，你 06:30 才打开这个对话：这台客户端记的开始时间是 06:30。
  thread.tasks.set("b1", { id: "b1", backgrounded: false, status: "running", toolUseId: "run", startedAt: Date.parse("2026-12-16T06:30:00Z") });
  const clicked = approval({ status: "allowed", by: "ui", decided_at: "2026-12-16T06:30:20Z" });
  const seen = (id: string) => id === clicked.id;
  assert.deepEqual(shape(groupEntries(groupTools(thread.items), { thread, approvals: [clicked], seen })), ["u1", "Claude> fold(run)", "request a-20261216-062130-0f1e2d"]);
  assert.deepEqual(shape(groupEntries(groupTools(thread.items), { thread, approvals: [clicked] })), ["u1", "Claude> fold(run)"], "没看到过在等的照旧按开始时间筛");
  thread.tasks.clear();
  assert.deepEqual(shape(groupEntries(groupTools(thread.items), { thread, approvals: [clicked], seen })), ["u1", "Claude> fold(run)", "request a-20261216-062130-0f1e2d"], "没有开始时间也留着");
});

test("改智能体的那一步画成“✓”小条：不收进过程、放在它后面；后来又改回去的（撤最近那次）、记了又忘掉的标出来；只回一个“。”的不显示", () => {
  const set = (id: string, tier: string, said: string, verb = "set") =>
    bash(id, verb === "set" ? `cc-agents set agents.laptop/chatgpt.tier '"${tier}"'` : "cc-agents revert laptop/chatgpt", JSON.stringify({ ok: true, path: "agents.laptop/chatgpt.tier", value: tier, said }));
  const memory = (id: string, verb: string, said: string) => bash(id, `cc-agents memory laptop/chatgpt ${verb} '改接口要改文档'`, JSON.stringify({ ok: true, key: "laptop/chatgpt", memory: [], said }));
  const items: Item[] = [
    user("u1", "别让它改代码"),
    bash("b1", "cc-agents list --json", "{}"),
    set("s1", "read", "项目只能看，不能改"),
    text("t1", "以后它只看、不动手。"),
    { kind: "turn", id: "r1", durationMs: 1000 },
    user("u2", "只让它查资料，再记住改接口要改文档"),
    set("s2", "research", "只查资料，不接项目里的活"),
    memory("m1", "add", "记住：改接口要改文档"),
    user("u3", "这两个都不要了"),
    set("s3", "read", "项目只能看，不能改", "revert"),
    memory("m2", "drop", "忘掉：改接口要改文档"),
    user("u4", "它怎么看？"),
    bash("ask", "cc-exec ask laptop/chatgpt q.md", talkOut),
    text("t2", "。"),
  ];
  assert.deepEqual(shape(entries(items)), [
    "u1", "Claude> fold(b1)", "✓ 项目只能看，不能改", "t1", "r1",
    "u2", "Claude> ✓ 只查资料，不接项目里的活（已改回）", "✓ 记住：改接口要改文档（已改回）",
    "u3", "Claude> ✓ 项目只能看，不能改", "✓ 忘掉：改接口要改文档",
    "u4", "Claude> fold(ask)", "answer laptop/chatgpt", "answer server/antigravity",
  ]);
});

test("智能体的专属对话（quiet）：过程不摆出来，标志留给后面看得见的那一条；别家的话前面不留空的 Claude", () => {
  const items: Item[] = [
    user("u1", "别让它改代码"),
    bash("b1", "cc-agents list --json", "{}"),
    bash("s1", `cc-agents set agents.laptop/chatgpt.tier '"read"'`, JSON.stringify({ ok: true, path: "agents.laptop/chatgpt.tier", value: "read", said: "项目只能看，不能改" })),
    text("t1", "以后它只看、不动手。"),
    user("u2", "它怎么看？"),
    bash("ask", "cc-exec ask laptop/chatgpt q.md", talkOut),
    text("t2", "。"),
  ];
  const shown = entries(items, { quiet: true }).filter((e) => !(e.kind === "process" && e.quiet));
  assert.deepEqual(shape(shown), ["u1", "Claude> ✓ 项目只能看，不能改", "t1", "u2", "answer laptop/chatgpt", "answer server/antigravity"]);
});
