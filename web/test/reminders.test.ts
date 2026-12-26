// Claude 的提醒（PushNotification）什么时候算完（12-26 用户提：做完了要显示完成）。事件照 CLI 真实输出的顺序写。
// 运行：cd web && node --test test/reminders.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { activityText, apply, needsYou, newThread, onProcessExit, type Thread } from "../src/model.ts";
import { REPLY_PREFIX, SKIPPED } from "../src/answers.ts";

const say = (thread: Thread, ...content: unknown[]) => apply(thread, JSON.stringify({ type: "assistant", message: { id: `m${thread.items.length}`, role: "assistant", content } }));
const words = (thread: Thread, text: string) => say(thread, { type: "text", text });
const narrate = (thread: Thread, text: string) => apply(thread, JSON.stringify({ type: "assistant", thinking_display: "updates", message: { id: `m${thread.items.length}`, role: "assistant", content: [{ type: "thinking", thinking: text }] } }));
const call = (thread: Thread, id: string, name: string, input: Record<string, unknown>) => say(thread, { type: "tool_use", id, name, input });
const done = (thread: Thread, id: string, content = "ok", extra: { is_error?: boolean; answers?: Record<string, string> } = {}) =>
  apply(thread, JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(extra.is_error ? { is_error: true } : {}) }] }, ...(extra.answers ? { tool_use_result: { answers: extra.answers } } : {}) }));
const you = (thread: Thread, text: string) => apply(thread, JSON.stringify({ type: "user", uuid: `u${thread.items.length}`, message: { role: "user", content: text } }));
const system = (thread: Thread, event: Record<string, unknown>) => apply(thread, JSON.stringify({ type: "system", ...event }));
const turnEnd = (thread: Thread, extra: Record<string, unknown> = {}) => apply(thread, JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 1000, result: "完成", ...extra }));

/** 提醒一次，CLI 回“没推送到手机”。 */
const remind = (thread: Thread, id = "p1", message = "请在电脑上登录") => {
  call(thread, id, "PushNotification", { message });
  done(thread, id, "Mobile push not sent (Remote Control inactive).");
};
/** 放到后台等着的命令：CLI 先发 task_started，工具结果马上回来。 */
const background = (thread: Thread, id: string, input: Record<string, unknown> = {}, name = "Bash") => {
  call(thread, id, name, { ...(name === "Bash" ? { run_in_background: true } : {}), description: "等待用户在浏览器登录", command: "until check; do sleep 5; done", ...input });
  system(thread, { subtype: "background_tasks_changed", tasks: [{ task_id: `task-${id}`, task_type: "local_bash", description: "等待用户在浏览器登录" }] });
  system(thread, { subtype: "task_started", task_id: `task-${id}`, tool_use_id: id, is_backgrounded: true });
  done(thread, id, `Command running in background with ID: task-${id}.`);
};
/** 它退出了。`event`：Monitor 的通知带着最后打印的那行；后台 Bash 的不带。 */
const ends = (thread: Thread, id: string, status: "completed" | "failed" | "killed", event?: string) => {
  system(thread, { subtype: "task_updated", task_id: `task-${id}`, patch: { status, end_time: 1 } });
  system(thread, { subtype: "task_notification", task_id: `task-${id}`, tool_use_id: id, status: status === "killed" ? "stopped" : status });
  apply(thread, JSON.stringify({ type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: `<task-notification><task-id>task-${id}</task-id>${event ? `<event>${event}</event>` : ""}</task-notification>` } }));
};
/** Claude 收到通知后去读那条命令的输出（真实会话里几乎都是 `cat …/tasks/<任务>.output`）。 */
const look = (thread: Thread, id: string, output: string, extra: { is_error?: boolean } = {}) => {
  call(thread, `look-${id}`, "Bash", { command: `cat /tmp/claude-0/x/tasks/task-${id}.output; date`, description: "查看等待结果" });
  done(thread, `look-${id}`, output, extra);
};
const start = () => {
  const thread = newThread();
  you(thread, "帮我测一下");
  return thread;
};
/** 每条提醒现在的样子。 */
const states = (thread: Thread) => thread.items.flatMap((item) => (item.kind === "remind" ? [item.state] : []));

test("后台有命令在等你做完：它等到了就是“已完成”；等的时候 Claude 说别的、做别的、你发消息、一轮结束，都还在等你", () => {
  const thread = start();
  remind(thread);
  background(thread, "w1");
  narrate(thread, "登录窗口已经打开，等你登录。");
  call(thread, "b1", "Bash", { command: "ls" });
  done(thread, "b1");
  words(thread, "等你的这会儿我先核对文档。");
  you(thread, "顺便看看另一个文件");
  turnEnd(thread);
  assert.deepEqual(states(thread), ["waiting"]);
  assert.equal(needsYou(thread), true, "这一轮结束了，命令还在等");
  assert.equal(activityText(thread), "等你操作：请在电脑上登录");
  ends(thread, "w1", "completed");
  assert.equal(needsYou(thread), false, "命令退出了，侧栏不再说等你");
  assert.equal(activityText(thread), "思考中");
  assert.deepEqual(states(thread), ["waiting"], "等到没等到，看了输出才知道");
  look(thread, "w1", "READY\n\n[exited with code 0]");
  assert.deepEqual(states(thread), ["done"]);
});

test("那条命令没等到也会正常退出（只打印一句 TIMEOUT）：看到它的输出才定，不能没做也说已完成", () => {
  const waitLogin = { command: "for i in $(seq 1 180); do check && { echo READY; exit 0; }; sleep 5; done; echo TIMEOUT" };
  const cases = [
    [waitLogin, "READY\n\n[exited with code 0]\n最新日志：连接 TIMEOUTS 0 次", "done"],
    [waitLogin, "READY\n\n[exited with code 0]", "done"],
    [waitLogin, "TIMEOUT\n\n[exited with code 0]", "past"],
    [{ command: 'until ok; do sleep 1; done; echo "超时：还没连上"' }, "超时：还没连上", "past"],
    // 命令里看不出会打印什么（脚本自己写的），看输出的开头
    [{ command: "python wait_login.py | tail -5", description: "等用户登录" }, "检查了 180 次\n没等到登录", "past"],
    [{ command: "python wait_login.py | tail -5", description: "等用户登录" }, "已登录\n2026-12-16 connection timeout 3 次", "done"],
  ] as const;
  for (const [input, output, state] of cases) {
    const thread = start();
    remind(thread);
    background(thread, "w1", input);
    ends(thread, "w1", "completed");
    look(thread, "w1", output);
    assert.deepEqual(states(thread), [state], output);
  }
});

test("那条命令退出了，Claude 没看输出就往下做：命令里写着没等到会打印什么的说不准，没写的算等到了", () => {
  for (const [input, state] of [[{}, "done"], [{ command: "until check; do sleep 5; done; echo TIMEOUT" }, "past"]] as const) {
    const thread = start();
    remind(thread);
    background(thread, "w1", input);
    ends(thread, "w1", "completed");
    words(thread, "那边有结果了，我看一下。");
    assert.deepEqual(states(thread), ["waiting"], "还没看");
    look(thread, "w1", "<tool_use_error>Blocked</tool_use_error>", { is_error: true });
    assert.deepEqual(states(thread), ["waiting"], "没读成，不算看过");
    words(thread, "接着部署。");
    assert.deepEqual(states(thread), [state]);
  }
  // 没看输出就叫你做下一件事：前一条照样按等到了算。
  const nextStep = start();
  remind(nextStep, "p1", "先登录");
  background(nextStep, "w1");
  ends(nextStep, "w1", "completed");
  remind(nextStep, "p2", "再点确认");
  assert.deepEqual(states(nextStep), ["done", "waiting"]);
  // 刚退出、这一轮就结束了：通知会再叫醒它，先不下结论；看过别的才结束的，照上面定。
  const thread = start();
  remind(thread);
  background(thread, "w1");
  ends(thread, "w1", "completed");
  turnEnd(thread);
  assert.deepEqual(states(thread), ["waiting"]);
  assert.equal(needsYou(thread), false);
  call(thread, "b1", "Bash", { command: "ls" });
  done(thread, "b1");
  turnEnd(thread);
  assert.deepEqual(states(thread), ["done"]);
});

test("等的那条命令没等到（超时、被停掉）：说不准你做没做，不写已完成", () => {
  for (const status of ["failed", "killed"] as const) {
    const thread = start();
    remind(thread);
    background(thread, "w1");
    ends(thread, "w1", status);
    assert.deepEqual(states(thread), ["past"], status);
    assert.equal(needsYou(thread), false, status);
  }
});

test("等着的命令：Monitor 也算（整场盯着的不算）；后台编译、跑测试不算，它们跑完不等于你做完了", () => {
  const monitor = start();
  remind(monitor);
  background(monitor, "w1", { description: "登录到哪一步" }, "Monitor");
  ends(monitor, "w1", "completed", "登录好了");
  assert.deepEqual(states(monitor), ["done"], "通知里就带着它最后打印的话");
  const late = start();
  remind(late);
  background(late, "w1", { description: "登录到哪一步" }, "Monitor");
  ends(late, "w1", "completed", "超时，没等到登录");
  assert.deepEqual(states(late), ["past"]);

  for (const [name, input] of [["Monitor", { persistent: true }], ["Bash", { description: "Build the desktop app", command: "npm run build" }]] as const) {
    const thread = start();
    remind(thread);
    background(thread, "w1", input, name);
    ends(thread, "w1", "completed");
    assert.deepEqual(states(thread), ["waiting"], name);
    words(thread, "构建好了。");
    assert.deepEqual(states(thread), ["past"], name);
  }
});

test("等着的那条命令没跑起来（被拦下）：当没有它，照别的规矩走", () => {
  const thread = start();
  remind(thread);
  call(thread, "w1", "Bash", { run_in_background: true, description: "等待用户登录", command: "until ok; do sleep 1; done" });
  done(thread, "w1", "<tool_use_error>Blocked: sleep</tool_use_error>", { is_error: true });
  words(thread, "那我直接看一下。");
  assert.deepEqual(states(thread), ["past"]);
});

test("没有命令在等：Claude 只是接着说这条提醒，还在等你；又做了别的、再说话，才不再等，也不说你做完了", () => {
  const thread = start();
  remind(thread);
  words(thread, "已经提醒你了，点“应用修改”就行。");
  assert.deepEqual(states(thread), ["waiting"]);
  assert.equal(needsYou(thread), true);
  call(thread, "b1", "Bash", { command: "read-pcb" });
  assert.equal(needsYou(thread), true, "等结果的命令还在跑");
  done(thread, "b1");
  assert.equal(needsYou(thread), true, "结果回来了，还没说怎样");
  narrate(thread, "导入成功了，接着核对焊点。");
  assert.deepEqual(states(thread), ["past"]);
  assert.equal(needsYou(thread), false);
});

test("提醒后问你的卡片：答了、在输入框里回的，是“已回复”；跳过的不算", () => {
  const input = { questions: [{ question: "登录好了吗？", header: "登录", options: [{ label: "好了" }] }] };
  const cases = [
    ["Your questions have been answered: …", { answers: { "登录好了吗？": "好了" } }, "replied"],
    [`${REPLY_PREFIX}登录不了`, { is_error: true }, "replied"],
    [SKIPPED, { is_error: true }, "past"],
  ] as const;
  for (const [result, extra, state] of cases) {
    const thread = start();
    remind(thread);
    call(thread, "q1", "AskUserQuestion", input);
    done(thread, "q1", result, extra);
    assert.deepEqual(states(thread), [state], result);
    assert.equal(needsYou(thread), false, result);
  }
});

test("一轮结束时没有命令在等：对话里照样亮着，等你回话就是“已回复”；侧栏和状态行不再说等你；你自己打断的不再亮", () => {
  const thread = start();
  remind(thread);
  words(thread, "登录好了告诉我。");
  turnEnd(thread);
  assert.deepEqual(states(thread), ["waiting"]);
  assert.equal(needsYou(thread), false);
  assert.equal(activityText(thread), "");
  you(thread, "登录好了");
  assert.deepEqual(states(thread), ["replied"]);

  const stopped = start();
  remind(stopped);
  turnEnd(stopped, { subtype: "error_during_execution", is_error: true });
  assert.deepEqual(states(stopped), ["past"]);
});

test("别的后台任务的通知叫醒 Claude、它接着往下说：不再等", () => {
  const thread = start();
  call(thread, "login", "Bash", { command: "login", run_in_background: true });
  system(thread, { subtype: "task_started", task_id: "task-login", tool_use_id: "login", is_backgrounded: true });
  done(thread, "login");
  remind(thread);
  words(thread, "登录好会自动继续。");
  turnEnd(thread);
  ends(thread, "login", "completed");
  words(thread, "登录成功了。");
  assert.deepEqual(states(thread), ["past"]);
});

test("又发了新的提醒：前一条没有命令在等的不再亮；有命令在等的两条都亮着，各看各的", () => {
  const plain = start();
  remind(plain, "p1", "先打开软件");
  remind(plain, "p2", "再点“应用修改”");
  assert.deepEqual(states(plain), ["past", "waiting"]);

  const both = start();
  remind(both, "p1", "登录甲");
  background(both, "w1");
  remind(both, "p2", "登录乙");
  background(both, "w2");
  assert.equal(activityText(both), "等你操作：登录乙");
  ends(both, "w2", "completed");
  look(both, "w2", "READY");
  assert.deepEqual(states(both), ["waiting", "done"]);
  assert.equal(activityText(both), "等你操作：登录甲");
  ends(both, "w1", "completed");
  look(both, "w1", "READY");
  assert.deepEqual(states(both), ["done", "done"]);
});

test("进程没了：不再等；从头重放一遍还是同样的结果，不多出提醒", () => {
  const thread = start();
  remind(thread);
  background(thread, "w1");
  remind(thread);
  assert.deepEqual(states(thread), ["waiting"], "同一条提醒再来一遍不重复");
  onProcessExit(thread);
  assert.deepEqual(states(thread), ["past"]);
  assert.equal(needsYou(thread), false);
});
