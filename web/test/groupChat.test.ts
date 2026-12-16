// 群聊式显示（12-16「协同」放开权限轮 2，设计仓库 plans/agents-open.md）：有别家参与的对话里，别家每次的话单独一条
// （讨论各家的回答、派活的结论、请示卡片），Claude 的话前面标 Claude；普通对话不变。输出照 agent-config 的 cc-exec 写。
// 运行：cd web && node --test test/groupChat.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Approval } from "../src/agents.ts";
import { groupEntries, isGroupThread, pendingText, resultParts, type GroupEntry } from "../src/groupChat.ts";
import { groupTools, newThread, type Item, type ToolItem } from "../src/model.ts";

const tool = (id: string, name: string, input: Record<string, unknown>, result?: string, isError = false): ToolItem =>
  ({ kind: "tool", id, name, input, ...(result !== undefined ? { result } : {}), ...(isError ? { isError } : {}), children: 0 });
const bash = (id: string, command: string, result?: string, isError = false) => tool(id, "Bash", { command }, result, isError);
const user = (id: string, text: string): Item => ({ kind: "user", id, text });
const text = (id: string, body: string): Item => ({ kind: "text", id, text: body, live: false });

const TALK_ID = "t-20261216-061502-4c9e1a";
const talkOut = [
  `讨论 ${TALK_ID} 第 1 轮：问 laptop/codex、server/antigravity（自动挑的：能讨论的每种一台）`,
  "",
  "==== laptop/codex（gpt-6.1-sol / medium），用时 18 秒 ====",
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

/** 只看每条是什么、谁说的、前面标不标 Claude：块写条目 id，派活 / 讨论那一行写工具 id，别家的写是谁。 */
function shape(entries: GroupEntry[]): string[] {
  return entries.map((e) => {
    switch (e.kind) {
      case "block": {
        const id = e.block.kind === "tools" ? e.block.id : e.block.item.id;
        return `${e.head ? "Claude> " : ""}${id}`;
      }
      case "call":
        return `${e.head ? "Claude> " : ""}call ${e.tool.id}`;
      case "answer":
        return `answer ${e.agent}`;
      case "result":
        return `result ${e.agent}`;
      case "request":
        return `request ${e.approval.id}`;
    }
  });
}

function entries(items: Item[], extra: { approvals?: Approval[]; output?: (path: string) => string | undefined; phase?: "idle" | "tool" } = {}) {
  const thread = newThread();
  thread.items.push(...items);
  thread.phase = extra.phase ?? "idle";
  return groupEntries(groupTools(thread.items), { thread, approvals: extra.approvals ?? [], output: extra.output });
}

test("有一次认得出的派活或讨论才算群聊；普通对话、只在文字里提到 cc-exec 的不算", () => {
  assert.equal(isGroupThread([user("u1", "问问"), bash("b1", "cc-exec ask auto q.md", talkOut)]), true);
  assert.equal(isGroupThread([user("u1", "看看"), bash("b1", "rg -n 'cc-exec ask' notes.md", "notes.md:3:cc-exec ask"), text("t1", "cc-exec ask 怎么用")]), false);
  assert.equal(isGroupThread([]), false);
});

test("Claude 那一段前面标 Claude：用户消息、别家的话之后的第一段；同一段里的工具、派活那一行不再标；一轮结束这类系统行不标、也不打断", () => {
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
    "u1", "Claude> t1", "g-w1", "call ask", "answer laptop/codex", "answer server/antigravity", "Claude> t2", "r1", "u2", "n1", "Claude> t3",
  ]);
});

test("派活、讨论是 Claude 在这一段里做的第一件事时，那一行前面标 Claude", () => {
  assert.deepEqual(shape(entries([user("u1", "派个活"), bash("run", "cc-exec run antigravity .cc/t.md", runOut)])), ["u1", "Claude> call run", "result server/antigravity"]);
});

test("讨论：每家一条，带模型、用时；没答出来的写原因", () => {
  const got = entries([user("u1", "问问"), bash("ask", "cc-exec ask auto .cc/q.md", talkOut)]);
  const answers = got.filter((e) => e.kind === "answer");
  assert.deepEqual(answers.map((a) => a.kind === "answer" && [a.agent, a.model, a.seconds, a.error, a.text]), [
    ["laptop/codex", "gpt-6.1-sol / medium", 18, undefined, "按会话分文件。"],
    ["server/antigravity", "默认模型", undefined, "超过 20 分钟没答完", ""],
  ]);
  const call = got.find((e) => e.kind === "call");
  assert.ok(call && call.kind === "call" && call.state.status === "done" && call.raw === null);
});

test("派活：结论单独一条（谁做的照输出，服务器上的写 server/<种类>）；请示按派活编号放在那一行和结论之间", () => {
  const decided = approval({ id: "a-20261216-062200-aaaaaa", created: "2026-12-16T06:22:00Z", status: "denied", by: "ui", decided_at: "2026-12-16T06:22:20Z" });
  const got = entries([user("u1", "派个活"), bash("run", "cc-exec run gemini .cc/t.md", runOut)], { approvals: [decided, approval()] });
  assert.deepEqual(shape(got), ["u1", "Claude> call run", "request a-20261216-062130-0f1e2d", "request a-20261216-062200-aaaaaa", "result server/antigravity"]);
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
  assert.deepEqual(shape(got), ["u1", "Claude> call run", "request a-20261216-062100-dddddd", "request a-20261216-062130-0f1e2d"]);
  const call = got[1]!;
  assert.ok(call.kind === "call" && call.state.status === "running");
});

test("没有在跑的：对不上编号、已经定了的请示不显示（旧的、对话里看不到的那次）", () => {
  const old = approval({ run: "20261216-000000-000000", status: "expired", by: "timeout" });
  const got = entries([user("u1", "派个活"), bash("run", "cc-exec run antigravity .cc/t.md", runOut)], { approvals: [old] });
  assert.deepEqual(shape(got), ["u1", "Claude> call run", "result server/antigravity"]);
});

test("被拦下、失败写原因；排队写那一句；输出认不出的留原文（照旧能展开看），都没有别家的条", () => {
  const blocked = bash("b1", "cc-exec run antigravity .cc/t.md", "PreToolUse:Bash hook error: 这个对话的「协同」关着：要派活请用户在消息里点名", true);
  const queued = bash("b2", "cc-exec run codex ro .cc/t.md", "Exit code 4\nlaptop 离线，这次没跑：已排队，派活编号 20261216-063000-0a9b3c。设备上线后由 botd 派给 laptop/codex", true);
  const odd = bash("b3", "cc-exec run antigravity .cc/t.md", "Exit code 1\ncc-exec: 登记表挑了 server/antigravity，可它还没在服务器上配好", true);
  const got = entries([user("u1", "派几个活"), blocked, queued, odd]);
  assert.deepEqual(shape(got), ["u1", "Claude> call b1", "call b2", "call b3"]);
  const [, b1, b2, b3] = got;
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
  assert.deepEqual(shape(none), ["u1", "Claude> call ask"]);
  assert.ok(none[1]!.kind === "call" && none[1].state.outputPath === path);
  const read = groupEntries(groupTools(thread.items), { thread, approvals: [], output: (p) => (p === path ? talkOut : undefined) });
  assert.deepEqual(shape(read), ["u1", "Claude> call ask", "answer laptop/codex", "answer server/antigravity"]);
});

test("12-15 的旧派活（设备上的 codex）照样认：结论单独一条，谁做的写那台设备的 codex", () => {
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
  assert.deepEqual(shape(got), ["u1", "Claude> call fix", "result laptop/codex"]);
  assert.ok(got[1]!.kind === "call" && got[1].state.status === "problems");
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
  assert.deepEqual(shape(entries([user("u1", "派个活"), odd], { approvals: [pending, decided] })), ["u1", "Claude> call odd", "request a-20261216-062130-0f1e2d"]);
});

test("讨论的请示按讨论编号对上（派活记录是 <讨论编号>-<轮>-<序号>），只认编号后面接“-”的", () => {
  const ask = bash("ask", "cc-exec ask auto .cc/q.md", talkOut);
  const mine = approval({ run: `${TALK_ID}-1-2`, status: "allowed", by: "ui" });
  const other = approval({ id: "a-20261216-062200-aaaaaa", run: `${TALK_ID}0-1-1`, status: "allowed", by: "ui" });
  assert.deepEqual(shape(entries([user("u1", "问问"), ask], { approvals: [mine, other] })).filter((s) => s.startsWith("request")), ["request a-20261216-062130-0f1e2d"]);
});
