// 开发时的假后端：用真实录制驱动界面，不需要 Rust 和服务器。
// `?scene=offline`、`?scene=conn` 模拟设备离线和断线。
import approval from "../../testdata/recordings/approval/stream.jsonl?raw";
import interrupt from "../../testdata/recordings/interrupt/stream.jsonl?raw";
import plan from "../../testdata/recordings/plan/stream.jsonl?raw";
import question from "../../testdata/recordings/question/stream.jsonl?raw";
import { ownChatOf } from "./agentPage.ts";
import { REPLY_PREFIX, SKIPPED } from "./answers.ts";
import { demoAdding, demoAgents, demoTune, GROUP_RUN } from "./demoAgents.ts";
import { demoBotAttach, demoBotInput, demoBots } from "./demoBots.ts";
import type { HostLoad } from "./generated/HostLoad.ts";
import type { UiEvent } from "./generated/UiEvent.ts";
import type { Hub } from "./hub.ts";
import { NEW_DRAFT } from "./nav.ts";
import type { Store } from "./store.ts";

const params = new URLSearchParams(location.search);
const scene = params.get("scene");
localStorage.setItem("cchub.url", "ws://demo");
if (params.get("theme")) localStorage.setItem("cchub.theme", params.get("theme")!);
// `?pane=changes` 等：打开指定窗格，`?pane=` 关闭。
// 窗格每个会话各记各的：给 `?s=` 选中的那个会话打开；不带参数就都不开，免得上一张截图的带到下一张。
localStorage.setItem("cchub.panes", JSON.stringify({ [params.get("s") ?? NEW_DRAFT]: params.get("pane") }));
// 新会话页选中的项目（`?cwd=<目录>`，`?cwd=` 是一个都没选过）；用过的项目从会话列表里来。
localStorage.setItem("cchub.cwd", params.get("cwd") ?? "/mnt/laptop/d/demo-api");
localStorage.removeItem("cchub.workspaces");
// `?sidew=<px>` `?panew=<px>`：会话栏、窗格宽度；`?collapsed=1|0`：会话栏收起（和拖动、收起后的存储一样，但每次加载不带参数就清掉）。
// 截图用的无头浏览器会保留 localStorage，所以不写参数就回到默认，免得上一张的设置带到下一张。
// `?device=<设备名>`：侧栏设备切换器选中的设备（同样不带就回到“全部设备”）。
for (const [name, key] of [["sidew", "cchub.sideWidth"], ["panew", "cchub.paneWidth"], ["collapsed", "cchub.sideCollapsed"], ["device", "cchub.deviceFilter"]]) {
  const value = params.get(name);
  if (value) localStorage.setItem(key, name === "collapsed" ? (value === "1" ? "1" : "0") : value);
  else localStorage.removeItem(key);
}
// `?frame=custom`：浏览器里模拟无边框窗口，显示窗口按钮（见 platform.ts 的 customFrame）。
// `?click=<选择器>`：元素出现后点一下，用来截图检查弹出菜单、撤回插入的消息等。
// 不能按固定时间点：排队场景等元素要在连接之后才生成，曾经点早了什么也没点到（见下面 `?hover=` 的说明）。
// `?then=<选择器>`：点完 click 的元素后，再等这个元素出现并点一下（两级菜单）；可以写多个，依次点。
if (params.get("click")) {
  const clickInTurn = (selectors: string[]) => {
    if (selectors.length) whenPresent(selectors[0], (el) => { (el as HTMLElement).click(); clickInTurn(selectors.slice(1)); });
  };
  clickInTurn([params.get("click")!, ...params.getAll("then")]);
}
// `?range=today|7d|30d|all`：使用情况窗格的范围（会记住，截图时每张都写明）。
if (params.get("range")) localStorage.setItem("cchub.usageRange", params.get("range")!);
// `?metric=tokens|requests`：使用情况柱状图显示模型 token 还是请求次数（会记住）。
if (params.get("metric")) localStorage.setItem("cchub.usageMetric", params.get("metric")!);
// `?models=tokens|cost`：常用模型显示 token 还是费用（会记住）。
if (params.get("models")) localStorage.setItem("cchub.usageModelView", params.get("models")!);
// `?hover=<选择器>`：元素出现后模拟鼠标移上去，用来截图检查悬停浮层。
// 统计数据异步到达；无头浏览器的虚拟时钟会跑在网络加载前面，不能按定时等，要看元素出现。
if (params.get("hover")) whenPresent(params.get("hover")!, (el) => el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
// `?focus=<选择器>`：元素出现后让它拿到焦点（无头截图里触屏不自动聚焦输入框；配合 `?draft=@` 看 @ 菜单）。
if (params.get("focus")) {
  whenPresent(params.get("focus")!, (el) => {
    (el as HTMLElement).focus();
    // 光标放到最后（像刚打完字），@ 菜单才认得出光标前的 @。改光标不会让 React 的 onSelect 响（Chrome 在输入框里的
    // selectionchange 不冒泡到 document），补一个 keyup，React 就去读光标了（真打字时 onChange、keyup 都会读）。
    if (el instanceof HTMLTextAreaElement) {
      el.setSelectionRange(el.value.length, el.value.length);
      el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    }
  });
}

function whenPresent(selector: string, run: (el: Element) => void): void {
  const observer = new MutationObserver(() => {
    const el = document.querySelector(selector);
    if (!el) return;
    observer.disconnect();
    run(el);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

let loadTick = 0;

/**
 * 假负载，参照一台 2 核、2 GB 的服务器，会话和会话栏的演示数据一致。数值按次数起伏，不用随机数，截图可重复。
 * `?scene=load-busy` 繁忙（负载是核数的 5 倍），`load-lowmem` 内存紧张。
 */
function demoHostLoad(): HostLoad {
  const tick = loadTick++;
  const wave = (base: number, spread: number) => Math.max(0, Math.round(base + Math.sin(tick * 1.3 + base) * spread));
  const busy = scene === "load-busy";
  const lowmem = scene === "load-lowmem";
  const scale = busy ? 1 : lowmem ? 0.6 : 0.3;
  const extra = lowmem ? 140 : 0;
  const byCpu = (a: { cpu_permille: number }, b: { cpu_permille: number }) => b.cpu_permille - a.cpu_permille;
  const sessions = [
    { session: "rich", cpu_permille: wave(380 * scale, 30), mem_mb: 268 + extra },
    { session: "approval", cpu_permille: wave(30 * scale, 8), mem_mb: 214 + extra },
    { session: "plan", cpu_permille: wave(20 * scale, 6), mem_mb: 196 + extra },
    { session: "question", cpu_permille: wave(10 * scale, 4), mem_mb: 181 + extra },
  ].sort(byCpu);
  const others = [
    { pid: 31337, name: "claude", cwd: "/root/notes", cpu_permille: wave(310 * scale, 25), mem_mb: 246 + extra / 4 },
    { pid: 812, name: "nginx", cwd: "/", cpu_permille: wave(20 * scale, 5), mem_mb: 38 },
    { pid: 640, name: "tailscaled", cwd: "/", cpu_permille: wave(10, 3), mem_mb: 46 },
    { pid: 2301, name: "hubd", cwd: "/", cpu_permille: 4, mem_mb: 9 },
  ].sort(byCpu);
  const sum = [...sessions, ...others].reduce((total, item) => total + item.cpu_permille, 0) + 15;
  const used = busy ? 1226 : lowmem ? 1826 : 1016;
  return {
    cpus: 2,
    cpu_permille: Math.min(1000, busy ? Math.max(sum, wave(965, 20)) : sum),
    load_x100: busy ? [1091, 1155, 981] : lowmem ? [240, 210, 180] : [62, 81, 74],
    mem_total_mb: 1967,
    mem_available_mb: 1967 - used,
    sessions,
    others,
  };
}

function until(recording: string, needle: string): string[] {
  const lines = recording.split("\n").filter(Boolean);
  const index = lines.findIndex((line) => line.includes(needle));
  return index < 0 ? lines : lines.slice(0, index + 1);
}

/** 使用情况演示数据：按权重把当天的四项分给各模型。 */
function demoModels(messages: number, weights: Record<string, number>): Record<string, [number, number, number, number]> {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  return Object.fromEntries(
    Object.entries(weights).map(([model, w]) => {
      const share = w / total;
      return [model, [messages * 3, messages * 900, messages * 4000, messages * 60000].map((v) => Math.round(v * share)) as [number, number, number, number]];
    }),
  );
}

/** 假的按项目用量：每个模型的 token 按各项目的偏好分给三个项目，看得出项目之间的模型构成不同。 */
const DEMO_PROJECT_MIX: Record<string, Record<string, number>> = {
  "/mnt/pc/d/demo-api": { "claude-opus-5-5": 0.7, "claude-sonnet-5-5": 0.2, "claude-haiku-5-5": 0.1, "claude-fable-5-2": 0.6 },
  "/mnt/mac-mini/Users/dev/cchub": { "claude-opus-5-5": 0.25, "claude-sonnet-5-5": 0.7, "claude-haiku-5-5": 0.3, "claude-fable-5-2": 0.4 },
  // 名字故意取长，检查“常用项目”拉宽窗格时名称能显示全
  "/root/team-handbook-and-meeting-notes": { "claude-opus-5-5": 0.05, "claude-sonnet-5-5": 0.1, "claude-haiku-5-5": 0.6, "claude-fable-5-2": 0 },
};
function demoProjectTokens(models: Record<string, [number, number, number, number]>) {
  return Object.fromEntries(Object.entries(DEMO_PROJECT_MIX).map(([cwd, mix]) => [cwd, Object.fromEntries(
    Object.entries(models).filter(([model]) => mix[model]).map(([model, q]) => [model, q.map((v) => Math.round(v * mix[model])) as [number, number, number, number]]),
  )]));
}

const user = (text: string) =>
  JSON.stringify({ type: "user", uuid: crypto.randomUUID(), timestamp: new Date(Date.now() - 12000).toISOString(), message: { role: "user", content: text } });

const assistant = (id: string, content: unknown[]) =>
  JSON.stringify({ type: "assistant", message: { id, model: "claude-sonnet-5-5", content: content } });

const result = (id: string, content: string) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });

/** 进度更新：带文字、CLI 用 `narration_block_indexes` 标出的思考块（照 12-11 真实会话的格式）。 */
const narration = (id: string, text: string) =>
  JSON.stringify({ type: "assistant", narration_block_indexes: [0], thinking_display: "updates", message: { id, model: "claude-opus-5-5", content: [{ type: "thinking", thinking: text, signature: "" }] } });

/**
 * `?s=progress`：上一轮做完（进度更新折成“进展”，结论照常显示），这一轮 Claude 发了提醒、正在等你在别的电脑上点确认框：
 * 对话里一条醒目提醒，侧栏“等你” + 提醒原话，状态行“等你操作：…”。
 */
const progressLines = [
  user("现在应该可以了吧？"),
  narration("g1", "原板和这次的焊点表都读出来了，接下来对比芯片底下里面几圈。"),
  assistant("g2", [{ type: "tool_use", id: "g2a", name: "Bash", input: { command: "python3 compare_pads.py" } }]),
  result("g2a", "inner same set: True"),
  assistant("g2", [{ type: "tool_use", id: "g2b", name: "Read", input: { file_path: "/mnt/laptop/d/demo-api/docs/pads.md" } }]),
  result("g2b", "…"),
  narration("g3", "里面几圈和原板完全一致，只剩最外一圈有几个不同，再核对一下过孔尺寸。"),
  assistant("g4", [{ type: "tool_use", id: "g4a", name: "Grep", input: { pattern: "via" } }]),
  result("g4a", "3 处"),
  assistant("g5", [{ type: "text", text: "大概率可以了。芯片底下最难出线的是里面几圈，这部分和原板完全一样，原板已经做出来过。\n\n- **里面几圈**：留下的 39 个正好是原板接了线的那 39 个。\n- **最外一圈**：多 5 个、少 4 个，线直接往外走，不难。" }]),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 154000, usage: { output_tokens: 3800 } }),
  user("看看吧"),
  assistant("g6", [{ type: "text", text: "好，我在另一台电脑上开一份副本（不碰正式文件），新建一张空 PCB 让软件从原理图导入，然后读出实际放进去几个焊点。" }]),
  assistant("g7", [{ type: "tool_use", id: "g7a", name: "Bash", input: { command: "pcrun \"eda session list\"" } }]),
  result("g7a", "1 个会话"),
  assistant("g7", [{ type: "tool_use", id: "g7b", name: "Write", input: { file_path: "/mnt/laptop/d/demo-api/tmp/pcbimport.js", content: "// …" } }]),
  result("g7b", "ok"),
  narration("g8", "那台电脑上应该弹出了“从原理图导入 / 更新 PCB”的确认窗口，请您直接点击“应用修改”（或“确定”）；这是副本，不会动正式文件。我在等您的结果，最多等 4 分钟。"),
  assistant("g9", [{ type: "tool_use", id: "g9a", name: "PushNotification", input: { message: "请在另一台电脑上点“应用修改”（导入确认框），我在等结果" } }]),
  result("g9a", "Mobile push not sent (Remote Control inactive)."),
  assistant("g10", [{ type: "tool_use", id: "g10a", name: "Bash", input: { command: "timeout 330 pcrun \"& 'D:\\eda\\eda.exe' invoke --code-file pcbimport.js --args read\"" } }]),
];

/** 放到后台等你做完的命令：CLI 先发 task_started，工具结果马上回来；退出时发 task_updated、task_notification，Claude 再去读输出。 */
const waiter = (id: string, description: string) => [
  assistant(`m-${id}`, [{ type: "tool_use", id, name: "Bash", input: { command: "until check; do sleep 5; done", description, run_in_background: true } }]),
  JSON.stringify({ type: "system", subtype: "task_started", task_id: `task-${id}`, tool_use_id: id, task_type: "local_bash", description, is_backgrounded: true }),
  result(id, `Command running in background with ID: task-${id}.`),
];
const waiterDone = (id: string) => [
  JSON.stringify({ type: "system", subtype: "task_updated", task_id: `task-${id}`, patch: { status: "completed", end_time: Date.now() } }),
  JSON.stringify({ type: "system", subtype: "task_notification", task_id: `task-${id}`, tool_use_id: id, status: "completed", summary: `Background command completed (exit code 0)` }),
  assistant(`m-${id}r`, [{ type: "tool_use", id: `${id}r`, name: "Bash", input: { command: `cat /tmp/demo/tasks/task-${id}.output`, description: "看等到没有" } }]),
  result(`${id}r`, "READY\n\n[exited with code 0]"),
];
const reminded = (id: string, message: string) => [
  assistant(`m-${id}`, [{ type: "tool_use", id, name: "PushNotification", input: { message } }]),
  result(id, "Mobile push not sent (Remote Control inactive)."),
];
/**
 * `?s=remind`（12-26）：提醒的四种样子。等着的命令等到了（看它的输出）是“已完成”，你回了话是“已回复”，说不准的变淡“提醒过你”，
 * 最后一条还在等（这一轮结束了也还亮着）。
 */
const remindLines = [
  user("把演示服务装到另一台电脑上，要我点的地方叫我。"),
  ...reminded("rm1", "请在浏览器里登录演示服务，我在等结果"), ...waiter("rm1w", "等用户在浏览器登录"),
  assistant("rm1t", [{ type: "text", text: "等你登录的这会儿，我先把配置文件核对一遍。" }]),
  ...waiterDone("rm1w"),
  assistant("rm2t", [{ type: "text", text: "登录好了，接着装服务。" }]),
  ...reminded("rm2", "请看一眼另一台电脑的安装窗口，选装在哪个盘"),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 95000, usage: { output_tokens: 1200 } }),
  user("选了 D 盘"),
  ...reminded("rm3", "请把测试板插上电"),
  assistant("rm3b", [{ type: "tool_use", id: "rm3b", name: "Bash", input: { command: "pcrun \"serial list\"" } }]), result("rm3b", "COM5"),
  assistant("rm3t", [{ type: "text", text: "串口认到了，写入固件要你按一下板上的按钮。" }]),
  ...reminded("rm4", "请按住测试板上的 BOOT 键 3 秒，我在等它进入下载模式"), ...waiter("rm4w", "等板子进入下载模式"),
  assistant("rm4t", [{ type: "text", text: "它进入下载模式后我就接着写入。" }]),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 41000, usage: { output_tokens: 600 } }),
];

/** `?s=images` 用的两张小图：200×120 的“报错页面”截图、64×64 的柱状图。 */
const SHOT = { mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAMgAAAB4CAIAAAA48Cq8AAABOElEQVR42u3asQ2AIBRFUfZxBnsaZ3I9V2AARrC3szSagPHLuXkT6GkgpEnqUPIJBJbAElgSWAJLYElgCSyBJYElsASWBJbA0oCwdqlDYAksgSWwJLAElsCSwBJYAksCS2AJLOldWDUvZufAMrAMLAMLLAPLwDKwwDKwDCwDCywDy8AysMAysAwsA8tDP3lBKrAksASWwJLAElgCSwJLYAks6RmsTcEDS2AJLLDAAkvDwJLAElgCSwJLYAksqTEs90B/vW0CCyywBBZYYIEFllOhnAp9AoElsASWBJbAEljXuWFynQaWwBJYAgssBYElgSWwBJYElsASWBJYAktgSWDp87DmtQSanwoWWGCBJbAEFlhggSWwBBZYYIElsAQWWGCBpVawJLAElsCSwBJYAksCS2AJLOlmB6sKTMA2mjLPAAAAAElFTkSuQmCC" };
const CHART = { mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAcUlEQVR42u3azQmAMAyA0U7hMIUu4kgdtFsITiD0YH+iD75jIHn3pKvV0CUAAAAAAAAAgM8B6nk8BQAAAAAAAACwFaB/GQAAAADAvwEjJgEAAAAAxgDWngUAAAAAAAAAAAAAMBtQSg6RbxUAAACA17oBRseIbZ4Rw1AAAAAASUVORK5CYII=" };

/** 带截图的用户消息；`omitted` 模拟大图回传时被 hubd 省掉数据（`elide_base64` 把字段换成空串、记下省掉的字节数）。 */
const userWithImages = (text: string, images: { mediaType: string; data: string; omitted?: number }[]) =>
  JSON.stringify({
    type: "user",
    uuid: crypto.randomUUID(),
    timestamp: new Date(Date.now() - 12000).toISOString(),
    message: {
      role: "user",
      content: [
        ...images.map(({ mediaType, data, omitted }) => ({ type: "image", source: { type: "base64", media_type: mediaType, data, ...(omitted ? { cchub_omitted: omitted } : {}) } })),
        ...(text ? [{ type: "text", text }] : []),
      ],
    },
  });

const rich = [
  JSON.stringify({ type: "system", subtype: "init", session_id: "demo-rich" }),
  user("帮我修一下登录接口，并跑一遍相关测试。"),
  assistant("m1", [{ type: "thinking", thinking: "账号不存在和密码错误应该返回同一条提示，避免泄露账号是否存在。" }]),
  assistant("m1", [{ type: "text", text: "我先看了现有实现。问题在于账号不存在和密码错误走了**两条分支**，返回的提示不一致，这会泄露账号是否存在。修改后在 `sign_in` 里返回同一条错误：\n\n```python\ndef sign_in(email, password):\n    account = users.find(email)\n    if not account or not verify(password, account.hash):\n        return {\"ok\": False, \"error\": \"账号或密码错误\"}\n    return create_session(account.id)\n```" }]),
  assistant("m1", [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/work/src/auth.py" } }]),
  result("t1", "读取 184 行"),
  assistant("m1", [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/work/src/auth.py", old_string: "if not account: return None", new_string: "if not account or not verify(password, account.hash):\n    return {\"ok\": False, \"error\": \"账号或密码错误\"}" } }]),
  result("t2", "ok"),
  assistant("m1", [{ type: "tool_use", id: "t3", name: "Task", input: { description: "检查测试覆盖率" } }]),
  result("t3", "认证分支覆盖率 86%"),
  assistant("m1", [{ type: "tool_use", id: "t4", name: "Bash", input: { command: "sleep 60; echo ready" } }]),
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t4", is_error: true, content: "<tool_use_error>Blocked: sleep 60 followed by: echo ready</tool_use_error>" }] } }),
  assistant("m1", [{ type: "text", text: "测试结果如下，错误密码的用例现在已经通过：\n\n| 用例 | 结果 | 耗时 |\n| --- | --- | ---: |\n| 登录成功 | 通过 | 41 ms |\n| 错误密码 | 通过 | 38 ms |\n| 账号不存在 | 通过 | 35 ms |" }]),
  assistant("m2", [{ type: "thinking", thinking: "" }]),
  assistant("m2", [{ type: "tool_use", id: "s1", name: "Skill", input: { skill: "hub-ops" } }]),
  result("s1", "Launching skill: hub-ops"),
  JSON.stringify({ type: "user", isSynthetic: true, message: { content: [{ type: "text", text: "Base directory for this skill: /root/.claude/skills/hub-ops\n\n# 中枢运维\n\n这段是技能正文，不是用户说的话。" }] } }),
  assistant("m3", [{ type: "tool_use", id: "t6", name: "Read", input: { file_path: "/work/src/missing.py" } }]),
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t6", is_error: true, content: "<tool_use_error>File does not exist.</tool_use_error>" }] } }),
  assistant("m3", [{ type: "tool_use", id: "t7", name: "Bash", input: { command: "sleep 60; pytest" } }]),
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t7", is_error: true, content: "<tool_use_error>Blocked: sleep 60 followed by: pytest\n第二行详情\n第三行详情</tool_use_error>" }] } }),
  assistant("m1", [{ type: "tool_use", id: "t5", name: "Bash", input: { command: "pytest tests/auth_test.py -q" } }]),
];

/** 演示用的图：一张竖版“照片”（SVG），只用 ASCII，btoa 能直接编码。 */
function demoPhoto(label: string, hue: number, tilt: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960" viewBox="0 0 540 960">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,45%)"/><stop offset="1" stop-color="hsl(${hue + 30},60%,80%)"/></linearGradient></defs>` +
    `<rect width="540" height="960" fill="url(#g)"/><g transform="rotate(${tilt} 270 480)">` +
    `<rect x="60" y="560" width="420" height="420" fill="hsl(42,80%,52%)"/><circle cx="330" cy="420" r="60" fill="#2b2140"/>` +
    `<rect x="275" y="480" width="110" height="260" rx="30" fill="#3b2a5c"/></g>` +
    `<text x="24" y="60" font-family="sans-serif" font-size="40" fill="#fff">${label}</text></svg>`;
  return btoa(svg);
}

/**
 * `?s=photos`：Claude 用 Read 看图片、用户粘贴一张截图。图片数据按 hubd 实际发来的样子省掉（envelope.rs 的 elide_base64），
 * 界面按日志位置发 `images` 请求，下面的假后端按行号回图。`?scene=images-old`：旧 hubd 不认识这个请求。
 */
const PHOTOS: [string, number, number, [number, number, number]][] = [
  ["test.jpg", 215, 0, [1080, 1920, 96066]],
  ["dutch_1.png", 200, -18, [941, 1672, 2851721]],
  ["dutch_2.png", 225, 20, [941, 1672, 2456470]],
];
const DEMO_IMAGES = new Map<number, { media_type: string; data: string }[]>();
const photoLines = (() => {
  const elided = (size: number) => ({ type: "base64", media_type: "image/svg+xml", data: "", cchub_omitted: size });
  const lines = [
    JSON.stringify({ type: "user", uuid: "photo-ask", timestamp: new Date(Date.now() - 60000).toISOString(), message: { role: "user", content: [
      { type: "image", source: elided(80000) },
      { type: "text", text: "这是原图，把 ChatGPT 生成的两张荷兰角构图给我看看，和原图比一下" },
    ] } }),
    assistant("p1", [{ type: "text", text: "我先看原图和两张生成图。" }]),
  ];
  DEMO_IMAGES.set(0, [{ media_type: "image/svg+xml", data: demoPhoto("pasted", 30, 0) }]);
  PHOTOS.forEach(([file, hue, tilt, [w, h, bytes]], i) => {
    lines.push(assistant("p1", [{ type: "tool_use", id: `p${i}`, name: "Read", input: { file_path: `/mnt/laptop/d/demo-api/photos/${file}` } }]));
    DEMO_IMAGES.set(lines.length, [{ media_type: "image/svg+xml", data: demoPhoto(file, hue, tilt) }]);
    lines.push(JSON.stringify({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: `p${i}`, content: [{ type: "image", source: elided(bytes) }] }] },
      tool_use_result: { type: "image", file: { base64: "", type: "image/jpeg", originalSize: bytes, dimensions: { originalWidth: w, originalHeight: h } } },
    }));
  });
  lines.push(assistant("p1", [{ type: "text", text: "两张都合格：画面斜了约 20°，蹲低仰拍、全身入画；人物、衣服和场景都保持住了。" }]));
  // 这一轮已经结束：会话是空闲的，不显示“正在回复”。
  lines.push(JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 64000, num_turns: 4 }));
  return lines;
})();

const demoInit = (id: string) => JSON.stringify({ type: "system", subtype: "init", session_id: id });

/**
 * `?s=collab`：对话里派活、讨论那几块（「协同」C）：讨论答了（一家没答出来）、派活核对有问题、设备离线排队、被钩子拦下；
 * 第二轮里一个派活在后台跑（展开读输出）、一个停在审批卡片上。输出照 cc-exec 的格式写。
 */
const COLLAB_DIR = "/mnt/laptop/d/demo-api";
const COLLAB_OUT = "/tmp/claude-0/-mnt-laptop-d-demo-api/demo-collab/tasks/bscan01.output";
const collabTool = (id: string, name: string, input: Record<string, unknown>) => assistant(`m-${id}`, [{ type: "tool_use", id, name, input }]);
const collabResult = (id: string, content: string, isError = false) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } });
const writeTask = (id: string, file: string, content: string) => [collabTool(id, "Write", { file_path: `${COLLAB_DIR}/${file}`, content }), collabResult(id, "ok")];
const TALK_ID = "t-20261215-131502-4c9e1a";
const collabLines = [
  user("存会话用 SQLite 还是按文件？问问别家怎么看。顺手把重试逻辑抽成函数，改代码交给 ChatGPT。"),
  ...writeTask("c-w1", ".cc/q-store.md", "# 存会话用 SQLite 还是按会话分文件？\n\n背景：会话目录每天清理一次，一个会话一个 out 文件。"),
  collabTool("c-ask", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec ask auto .cc/q-store.md`, description: "问几家存会话的做法" }),
  collabResult("c-ask", [
    `讨论 ${TALK_ID} 第 1 轮：问 laptop/chatgpt、laptop/grok、server/antigravity（自动挑的：能讨论的每种一台）`,
    "",
    "==== laptop/chatgpt（gpt-6.1-sol / medium），用时 18 秒 ====",
    "按会话分文件。\n\n- 清理就是删目录，不用担心锁；\n- 单个会话坏了不影响别的。",
    "",
    "==== laptop/grok（默认模型） ✗ 没登录（在设备上运行 grok login） ====",
    "",
    "==== server/antigravity（默认模型），用时 41 秒 ====",
    "也选按文件。SQLite 要处理并发写和迁移，这里收益不大。",
    "",
    `讨论编号 ${TALK_ID}。追问：把新问题写进文件，cc-exec ask auto <文件> --follow ${TALK_ID}（auto 就是这一轮这几家）；各家原话：cc-agents talk get ${TALK_ID}`,
  ].join("\n")),
  assistant("c-t1", [{ type: "text", text: "两家都倾向按会话分文件。接着派 ChatGPT 抽重试逻辑。" }]),
  ...writeTask("c-w2", ".cc/task-retry.md", "# 把三处重试逻辑抽成 retry()\n\n范围：src/http.ts、src/retry.ts\n完成后运行：npm test"),
  collabTool("c-fix", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec run chatgpt rw .cc/task-retry.md`, description: "派 ChatGPT 改代码" }),
  collabResult("c-fix", [
    "Exit code 3",
    "[13:20:05] 在 laptop 上运行 chatgpt（可写，gpt-6.1-sol），派活编号 20261215-132005-7d1f0b，日志 .cc/chatgpt.log",
    "[13:25:17] 结束，用时 312 秒，退出码 0",
    "==== 结论 ====",
    "抽成了 `retry()`，三处调用都换了，测试通过。",
    "==== 自动核对 ====",
    "本次改动 3 个文件：src/http.ts、src/retry.ts、src/client.ts",
    "✗ 范围外的改动（并行运行时也可能是另一个任务改的）：",
    "  src/client.ts",
    "重跑任务单「完成后运行」的命令（以这里的结果为准，不只看执行器的汇报）：",
    "$ npm test",
    "✓ 退出码 0，用时 9 秒",
    "核对结果：有问题，见上面的 ✗",
    "派活编号 20261215-132005-7d1f0b：审查完运行 cc-exec review 20261215-132005-7d1f0b pass|fail [说明]",
  ].join("\n"), true),
  ...writeTask("c-w3", ".cc/task-docs.md", "# 对一下接口文档和实现"),
  collabTool("c-docs", "Bash", { command: "cd /mnt/office-pc/e/billing && cc-exec run chatgpt ro .cc/task-docs.md", description: "派 ChatGPT 对文档" }),
  collabResult("c-docs", "Exit code 4\noffice-pc 离线，这次没跑：已排队，派活编号 20261215-132611-0a9b3c。设备上线后由 botd 派给 office-pc/chatgpt，结果写进 cchub bot 视图的“派活”对话；12-16 21:26（北京时间） 前没上线就作废。撤销：cc-agents queue drop 20261215-132611-0a9b3c", true),
  collabTool("c-grok", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec ask laptop/grok .cc/q-store.md`, description: "单独问 grok" }),
  collabResult("c-grok", "PreToolUse:Bash hook error: laptop 的 grok 停用了：在「设备」页打开它，或换一家问", true),
  assistant("c-t2", [{ type: "text", text: "`src/client.ts` 是范围外的改动，我看了，是 ChatGPT 顺手改的调用，保留。" }]),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 412000, num_turns: 9 }),
  user("再查一下现在哪些地方读写会话文件，然后把读写收到一个模块里。"),
  ...writeTask("c-w4", ".cc/task-scan.md", "# 查一下哪些地方读写会话文件\n\n范围：src/"),
  collabTool("c-scan", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec run chatgpt ro .cc/task-scan.md`, description: "派 ChatGPT 查会话读写", run_in_background: true }),
  collabResult("c-scan", `Command running in background with ID: bscan01. Output is being written to: ${COLLAB_OUT}. You will be notified when it completes. To check interim output, use Read on that file path.`),
  JSON.stringify({ type: "system", subtype: "task_started", task_id: "bscan01", tool_use_id: "c-scan", description: "派 ChatGPT 查会话读写", task_type: "local_bash", is_backgrounded: true }),
  ...writeTask("c-w5", ".cc/task-store.md", "# 把会话文件的读写收进 store 模块\n\n范围：src/store/"),
  collabTool("c-move", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec run chatgpt rw .cc/task-store.md`, description: "派 ChatGPT 改代码" }),
  JSON.stringify({ type: "control_request", request_id: "collab-ask", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: `cd ${COLLAB_DIR} && cc-exec run chatgpt rw .cc/task-store.md`, description: "派 ChatGPT 改代码" }, tool_use_id: "c-move" } }),
];

/**
 * `?s=group`：群聊（12-16「协同」放开权限）：@ 了 Antigravity 问方案（长回答先显示几行），派服务器上的 Antigravity 改代码
 * （结论、自动核对，中途两条请示：一条你拒了、一条在「派活」对话里批了），第三轮又派一次、停在等你点的请示卡片上
 * （demoAgents.ts 的 `approvals`；`?decide=late` 点的时候已经在别处定了）。输出照 cc-exec 的格式写。
 */
const GROUP_TALK = "t-20261216-061502-4c9e1a";
const longAnswer = [
  "按会话分文件。理由按重要性排：",
  "",
  "1. **清理就是删目录**：hubd 每天按保留期删会话目录，文件跟着目录走，不用另外做 VACUUM，也不会有删了一半的库。",
  "2. **坏了只坏一个**：一个会话的文件写坏了，读到坏行截断就行；SQLite 文件坏了要整个修。",
  "3. **并发简单**：同一时间只有一个进程写同一个会话，按文件天然不抢锁。",
  "4. **搬目录方便**：缓存搬家就是移动一个文件夹。",
  "",
  "SQLite 的好处是查询方便（跨会话搜索、统计），但现在没有这个需求；以后要搜，可以另建一个只读的索引，不影响按文件存。",
  "",
  "要注意的两点：",
  "",
  "- 文件名用会话 ID，别用标题（会改名）；",
  "- 写的时候先写临时文件再改名，断电不会留下半截。",
].join("\n");
const groupLines = [
  user("@Antigravity 存会话用 SQLite 还是按会话分文件？你怎么看"),
  assistant("g-t0", [{ type: "text", text: "好，我把原话转给 Antigravity。" }]),
  ...writeTask("g-w1", ".cc/q-store.md", "# 存会话用 SQLite 还是按会话分文件？"),
  collabTool("g-ask", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec ask antigravity .cc/q-store.md`, description: "问 Antigravity" }),
  collabResult("g-ask", [
    `讨论 ${GROUP_TALK} 第 1 轮：问 server/antigravity（按写的）`,
    "",
    "==== server/antigravity（gemini-4-neon-high），用时 47 秒 ====",
    longAnswer,
    "",
    `讨论编号 ${GROUP_TALK}。追问：把新问题写进文件，cc-exec ask auto <文件> --follow ${GROUP_TALK}；各家原话：cc-agents talk get ${GROUP_TALK}`,
  ].join("\n")),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 61000, num_turns: 3 }),
  user("那就按文件。把三处重试逻辑抽成 retry()，交给它改，改完你审查。"),
  assistant("g-t1", [{ type: "text", text: "派给服务器上的 Antigravity 改代码，它做完我审查、跑检查。" }]),
  ...writeTask("g-w2", ".cc/task-retry.md", "# 把三处重试逻辑抽成 retry()\n\n范围：src/http.ts、src/retry.ts\n完成后运行：npm test"),
  collabTool("g-run", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec run antigravity .cc/task-retry.md --type 重构`, description: "派 Antigravity 改代码" }),
  collabResult("g-run", [
    "项目归属：你自己的",
    `[06:20:05] 在 laptop 上运行 antigravity（在服务器的沙箱里，权限档可改，请示和电脑上的命令逐条把关，gemini-4-neon-high），派活编号 ${GROUP_RUN}，日志 .cc/antigravity.log`,
    `[06:21:30] 等你批准（a-20261216-062130-aaaaaa）：server/antigravity 要在电脑上执行 git push origin fix-retry（往外发东西）。在 cchub 对话里或 bot「派活」对话里点；10 分钟没人点按拒绝`,
    "[06:24:05] 结束，用时 240 秒，退出码 0",
    "==== 结论 ====",
    "抽成了 `retry()`（`src/retry.ts`），`src/http.ts` 里三处调用都换了；`npm test` 5 个都过。推送被拒，改动留在工作区。",
    "",
    "---",
    "状态：完成",
    "把关：放行 14 条、拒绝 1 条（规则 13、模型 0、你 2、超时 0、出错 0）；被拒的：git push origin fix-retry",
    "==== 自动核对 ====",
    "本次改动 2 个文件：src/http.ts、src/retry.ts",
    "✓ 都在任务单的范围里",
    "重跑任务单「完成后运行」的命令（以这里的结果为准，不只看执行器的汇报）：",
    "$ npm test",
    "✓ 退出码 0，用时 8 秒",
    "核对结果：通过",
    `派活编号 ${GROUP_RUN}：审查完运行 cc-exec review ${GROUP_RUN} pass|fail [说明]`,
  ].join("\n")),
  assistant("g-t2", [{ type: "text", text: "看过改动了：`retry()` 的退避和原来一致，三处调用都换对了。审查通过，我已经提交。" }]),
  JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 312000, num_turns: 6 }),
  user("再把会话文件的读写收进 store 模块，也交给它。"),
  ...writeTask("g-w3", ".cc/task-store.md", "# 把会话文件的读写收进 store 模块\n\n范围：src/store/"),
  collabTool("g-live", "Bash", { command: `cd ${COLLAB_DIR} && cc-exec run antigravity .cc/task-store.md`, description: "派 Antigravity 改代码" }),
  JSON.stringify({ type: "system", subtype: "task_started", task_id: "glive01", tool_use_id: "g-live", description: "派 Antigravity 改代码", task_type: "local_bash", is_backgrounded: false }),
];
/**
 * `?s=ask-long`（12-21）：问题里写着几百个字符的登录网址的提问卡片（网址显示成“打开 / 复制”，不撑出卡片），前面是答完的
 * 几种记录：答了、跳过、在输入框打字回的、被拒没回答；中间一段正文里的长网址在框内折行。
 */
const LOGIN_URL = "https://login.example.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3DQm9ndXNEZW1vQ2hhbGxlbmdlVmFsdWVGb3JUZXN0aW5nT25seQ%26uuid%3D00000000-0000-4000-8000-000000000000%26mode%3Dlogin%26redirectTarget%3Dcli&force_authkit=1";
const askInput = (header: string, question: string, labels: string[]) =>
  ({ questions: [{ question, header, multiSelect: false, options: labels.map((label, i) => ({ label, description: i ? "" : `选“${label}”就接着往下做` })) }] });
const askUse = (id: string, input: ReturnType<typeof askInput>) => assistant(`m-${id}`, [{ type: "tool_use", id, name: "AskUserQuestion", input }]);
const askAnswered = (id: string, input: ReturnType<typeof askInput>, answer: string) => JSON.stringify({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: `Your questions have been answered: "${input.questions[0]!.question}"="${answer}". You can now continue with these answers in mind.` }] },
  tool_use_result: { ...input, answers: { [input.questions[0]!.question]: answer } },
});
const askFailed = (id: string, text: string) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: true }] }, tool_use_result: `Error: ${text}` });
const askLogin = askInput("登录", `在任一台设备的浏览器里打开下面这个网址，登录并批准（页面可能显示别的品牌名，属正常）：\n${LOGIN_URL}\n浏览器显示登录成功后点“我登好了”。如果页面给了一串授权码要你贴回，把授权码贴进“其他”。`, ["我登好了", "过期了，重来", "先不登"]);
const askNow = askInput("现在登录", "已经装好了。现在登录吗？会给你一个网址，在任一台设备的浏览器里批准。", ["现在登录", "晚点"]);
const askKind = askInput("账号种类", "登录页先让选账号种类：你的额度在哪个账号上？", ["工作账号", "个人账号"]);
const askRegion = askInput("区域", "服务开在哪个区域？", ["东京", "新加坡"]);
const askPlan = askInput("套餐", "要不要顺便开通付费套餐？", ["开通", "不开通"]);
const askLongLines = [
  user("把演示服务装上，登录我来做。"),
  askUse("ak1", askNow), askAnswered("ak1", askNow, "现在登录"),
  askUse("ak2", askKind), askFailed("ak2", SKIPPED),
  askUse("ak3", askRegion), askFailed("ak3", `${REPLY_PREFIX}先用默认的，之后再改`),
  askUse("ak4", askPlan), askFailed("ak4", "The user doesn't want to proceed with this tool use. The tool use was rejected."),
  assistant("m-ak5t", [{ type: "text", text: `上一次生成的登录页在这里：${LOGIN_URL} ，过期了就重新生成。` }]),
  askUse("ak5", askLogin),
  JSON.stringify({ type: "control_request", request_id: "ak-r5", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "ak5", input: askLogin, requires_user_interaction: true } }),
];
/** `?s=ask-many`（12-22）：一次问四题的提问（第三题多选），前面是答完的记录（`&click=.step.qa>summary` 点开看每题一段），后面是还在等的卡片。 */
const askMany = { questions: [
  { header: "导出格式", question: "账单导出成哪种格式？\n现在只有网页能看，对账的人要拿去表格里算。", multiSelect: false, options: [{ label: "Excel（推荐）", description: "能直接算，带每月一页" }, { label: "CSV", description: "谁都能打开，没有分页和格式" }] },
  { header: "谁能导出", question: "哪些人能导出？\n已经定的：普通成员只能看自己的。", multiSelect: false, options: [{ label: "只有管理员（推荐）", description: "账单里有所有人的用量" }, { label: "所有人", description: "每人只能导出自己的" }] },
  { header: "带哪些列", question: "除了日期和金额，还要带哪些列？", multiSelect: true, options: [{ label: "谁用的（推荐）", description: "按人对账要用" }, { label: "用的哪个模型", description: "" }, { label: "备注", description: "大多是空的" }] },
  { header: "其余做法", question: "其余的我按下面这样做，约 1 小时。可以吗？\n- **金额**：保留两位小数，和页面上一致\n- **时间**：按北京时间，写到分钟\n- **大文件**：超过 5 万行分成几份，打成一个压缩包", multiSelect: false, options: [{ label: "可以，就这样做（推荐）", description: "现在开工" }, { label: "先给我看样表", description: "做一份假数据的，看过再写正式的" }] },
] };
const askManyAnswers = Object.fromEntries(askMany.questions.map((q, i) => [q.question, i === 3 ? "分成几份是啥意思，别的没问题" : i === 2 ? `${q.options[0]!.label}, 备注, 部门` : q.options[0]!.label]));
const askManyLines = [
  user("账单页加一个导出。"),
  assistant("m-am1", [{ type: "tool_use", id: "am1", name: "AskUserQuestion", input: askMany }]),
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "am1", content: "Your questions have been answered." }] }, tool_use_result: { ...askMany, answers: askManyAnswers } }),
  assistant("m-am2t", [{ type: "text", text: "“分成几份”是说：一个表格放不下五万行以上，就拆成几个文件，下载下来是一个压缩包。\n\n还有几处要你定。" }]),
  assistant("m-am2", [{ type: "tool_use", id: "am2", name: "AskUserQuestion", input: askMany }]),
  JSON.stringify({ type: "control_request", request_id: "am-r2", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "am2", input: askMany, requires_user_interaction: true } }),
];
/** `?s=ask-preview`（12-26）：选项带示意图、样稿的提问，选之前要能比着看。 */
const askPreview = { questions: [{ header: "提示语", question: "登录失败的提示用哪种写法？", multiSelect: false, options: [
  { label: "一句话（推荐）", description: "两种失败用同一句，看不出邮箱注册过没有", preview: "账号或密码错误，请重新输入。\n\n[ 重新输入 ]   忘记密码？" },
  { label: "写清是哪种", description: "好懂，但外人试几个邮箱就知道哪些注册过", preview: "┌ 登录 ──────────────────────────────┐\n│ 这个邮箱还没注册。                    │\n│ [ 用它注册 ]   换一个邮箱             │\n└────────────────────────────────────┘" },
] }] };
const askPreviewLines = [
  user("登录失败的提示改得好懂一点。"),
  assistant("m-ap1", [{ type: "tool_use", id: "ap1", name: "AskUserQuestion", input: askPreview }]),
  JSON.stringify({ type: "control_request", request_id: "ap-r1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "ap1", input: askPreview, requires_user_interaction: true } }),
];
/**
 * 智能体的专属对话（12-22，`?view=agents&agent=laptop/chatgpt`；别的几个没说过话）：改了一项、又不要了、问它一句。
 * `?scene=agents-asking` 它还在答，`?scene=agents-confirm` 放宽等你确认。`ownReply` 是演示里的假回话：句子里有“改代码”就真的
 * 改这一项（左边跟着变），别的都当问它的。
 */
const ownTool = (id: string, command: string, output?: string) => [collabTool(id, "Bash", { command, description: "" }), ...(output === undefined ? [] : [collabResult(id, output)])];
const ownSaid = (said: string) => JSON.stringify({ ok: true, path: "agents.laptop/chatgpt.tier", said });
const ownAsk = (id: string, agent: string, answer?: string) => ownTool(id, `cc-exec ask ${agent}:gpt-6.1-sol /tmp/q-${id}.md`, answer && `讨论 ${TALK_ID} 第 1 轮：问 ${agent}\n\n==== ${agent}（gpt-6.1-sol / medium），用时 12 秒 ====\n${answer}\n\n讨论编号 ${TALK_ID}。`);
const ownText = (id: string, text: string) => [assistant(`m-${id}`, [{ type: "text", text }]), JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 9000, num_turns: 2 })];
const ownConfirm = askInput("让 ChatGPT 改代码", "让它能改代码？它能改项目里的代码、跑测试；装软件、往外发东西还是会先问你。", ["可以改代码", "先不改"]);
const ownLines = [
  demoInit("demo-own"),
  user("别让它改代码"), ...ownTool("o1", `cc-agents set agents.laptop/chatgpt.tier '"read"' --why '别让它改代码'`, ownSaid("项目只能看，不能改")), ...ownText("o2", "改好了，它能看项目，不能改。"),
  user("刚才那个不要了"), ...ownTool("o3", "cc-agents revert laptop/chatgpt --why '刚才那个不要了'", ownSaid("可以改代码")), ...ownText("o4", "改回去了。"),
  user("登录失败一般从哪查起？"),
  ...(scene === "agents-asking" ? ownAsk("o5", "laptop/chatgpt") : [...ownAsk("o5", "laptop/chatgpt", "先看**令牌刷新**那一步：\n\n1. 服务端日志里有没有 401\n2. 请求带没带当前租户\n3. 重试时用的是不是旧令牌"), ...ownText("o6", "。")]),
  ...(scene === "agents-confirm" ? [
    user("让它做什么都不用问我"), askUse("o7", ownConfirm),
    JSON.stringify({ type: "control_request", request_id: "own-r7", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "o7", input: ownConfirm, requires_user_interaction: true } }),
  ] : []),
];
/** 添加一家的四段：装 → 问登录 → 你答了去检查 → 加好了；`?scene=agents-adding` 停在一段上，点“添加”的按秒走（`addReply`）。 */
const ADD_PARTS = ["install", "login", "check", "done"] as const;
const addPart = (part: (typeof ADD_PARTS)[number], key: string): string[] => {
  const [device, kind] = key.split("/"), run = (op: string) => `cc-exec agent ${op} ${kind}${device === "server" ? "" : ` --on ${device}`}`;
  if (part === "install") return [...ownTool("ad1", run("begin"), "开始添加"), ...ownTool("ad2", run("install"))];
  if (part === "login") return [collabResult("ad2", "装好了：2.0.25"), askUse("ad3", askLogin), JSON.stringify({ type: "control_request", request_id: "own-add", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "ad3", input: askLogin, requires_user_interaction: true } })];
  if (part === "check") return [askAnswered("ad3", askLogin, "我登好了"), ...ownTool("ad4", run("finish"))];
  return [collabResult("ad4", `登记好了：${key}`), ...ownText("ad5", "Grok 擅长出主意、挑毛病，在任何对话里 @Grok 就能用。\n\n先给它定的是只能讨论，公司的项目你点名才问它，想改直接跟我说。")];
};
function addReply(session: string, key: string, parts: readonly (typeof ADD_PARTS)[number][]): void {
  parts.forEach((part, i) => setTimeout(() => {
    demoAdding(key, part === "done" ? null : part);
    addPart(part, key).forEach((payload) => emit({ type: "event", session, class: "durable", seq: 0, payload }));
  }, 500 + i * 7000));
}
function ownReply(session: string, line: string): void {
  const text = String(JSON.parse(line).message.content), agent = ownChatOf(session)!, id = crypto.randomUUID();
  if (/^把 .+ 加到/.test(text)) {
    emit({ type: "event", session, class: "durable", seq: 0, payload: line });
    addReply(session, agent, ["install", "login"]);
    return;
  }
  const value = /别|不/.test(text) ? "read" : "write";
  const reply = text.includes("改代码")
    ? () => [...ownTool(id, `cc-agents set agents.${agent}.tier '"${value}"'`, demoTune(agent, "tier", value, text)), ...ownText(`${id}t`, "改好了。")]
    : () => [...ownAsk(id, agent, "这是演示版，正式版里这句由我自己回答。"), ...ownText(`${id}t`, "。")];
  const send = (payload: string) => emit({ type: "event", session, class: "durable", seq: 0, payload });
  send(line);
  setTimeout(() => reply().forEach((payload, i) => setTimeout(() => send(payload), i * 200)), 300);
}
const DISPATCH_CMD = "cd /mnt/laptop/d/demo-api && cc-exec run chatgpt rw .cc/task-retry.md";
const SESSIONS: { id: string; title: string; running: boolean; lines: string[]; parent?: string; archived?: boolean; cwd?: string; /** 多少秒前说过话，不写按排列先后。 */ ago?: number }[] = [
  { id: "approval", title: "修登录接口", running: true, lines: [user("把 hi 写进 marker，再写一句话。"), ...until(approval, '"can_use_tool"')] },
  { id: "plan", title: "拆分账单模块", running: true, lines: [user("先出方案，确认后再写 hello.txt。"), ...until(plan, '"can_use_tool"')] },
  { id: "question", title: "选择登录入口", running: true, lines: [user("问我选哪个颜色。"), ...until(question, '"can_use_tool"')] },
  { id: "rich", title: "整理认证测试", running: true, lines: scene === "effort" ? [...rich, JSON.stringify({ type: "assistant", effort: "high", message: { id: "m9", model: "claude-sonnet-5-5", content: [] } })] : rich },
  { id: "photos", title: "看生成的构图照片", running: false, lines: photoLines },
  { id: "interrupt", title: "跑一个长任务", running: false, lines: [user("运行 long.py"), ...interrupt.split("\n").filter(Boolean)] },
  // 多轮对话：检查左侧的轮次导航。
  { id: "turns", title: "多轮讨论", running: false, lines: Array.from({ length: 14 }, (_, i) => [
    user(`第 ${i + 1} 轮：${["看一下这个函数", "再加个测试", "改成异步", "补上错误处理"][i % 4]}`),
    assistant(`n${i}`, [{ type: "text", text: Array.from({ length: 3 + (i % 3) }, (_, k) => `第 ${i + 1} 轮回复第 ${k + 1} 段。这里是一段足够长的说明文字，用来把消息流撑高，方便检查滚动时当前轮的高亮是否跟着变化。`).join("\n\n") }]),
  ]).flat() },
  // `?s=long`：超过 20 轮、夹着工具行和长回复的会话，检查打开和切回时是否贴底。
  ...(params.get("s") === "ask-long" ? [{ id: "ask-long", title: "长网址提问", running: true, lines: askLongLines }] : []),
  ...(params.get("s") === "ask-many" ? [{ id: "ask-many", title: "账单导出", running: true, lines: askManyLines }] : []),
  ...(params.get("s") === "ask-preview" ? [{ id: "ask-preview", title: "登录失败的提示", running: true, lines: askPreviewLines }] : []),
  ...(params.get("s") === "remind" ? [{ id: "remind", title: "装演示服务", running: true, lines: remindLines }] : []),
  ...(params.get("s") === "long" ? [{ id: "long", title: "长会话", running: false, lines: Array.from({ length: 60 }, (_, i) => [
    user(`长会话第 ${i + 1} 轮`),
    ...Array.from({ length: i % 4 }, (_, k) => [
      assistant(`l${i}`, [{ type: "tool_use", id: `l${i}t${k}`, name: "Read", input: { file_path: `/work/src/f${k}.py` } }]),
      result(`l${i}t${k}`, "ok"),
    ]).flat(),
    assistant(`l${i}`, [{ type: "text", text: Array.from({ length: 1 + (i % 7) * 3 }, (_, k) => `第 ${i + 1} 轮第 ${k + 1} 段，足够长的说明文字，用来把消息流撑高。`).join("\n\n") }]),
  ]).flat() }] : []),
  // `?s=images`：带截图的消息（文字加图、只有图、数据被省掉的大图显示占位），输入框里也贴了截图。
  ...(params.get("s") === "images" ? [{ id: "images", title: "看报错截图", running: false, lines: [
    userWithImages("登录页报错了，截图在这，看下是哪里的问题", [SHOT]),
    assistant("i1", [{ type: "text", text: "截图里登录接口返回了 500，先看服务端日志。" }]),
    userWithImages("", [CHART]),
    assistant("i2", [{ type: "text", text: "这张是接口耗时，第一根最高。" }]),
    userWithImages("这张是在别的设备上发的原图", [{ mediaType: "image/png", data: "", omitted: 1_400_000 }]),
    assistant("i3", [{ type: "text", text: "大图回传时数据被省掉了，本机没有这张，显示成占位。" }]),
  ] }] : []),
  ...(params.get("s") === "progress" ? [{ id: "progress", title: "删除焊盘评估", running: true, lines: progressLines }] : []),
  ...(params.get("s") === "collab" ? [{ id: "collab", title: "存会话的方案", running: true, cwd: COLLAB_DIR, lines: collabLines }] : []),
  ...(params.get("s") === "group" ? [{ id: "group", title: "重试逻辑交给 Antigravity", running: true, cwd: COLLAB_DIR, lines: groupLines }] : []),
  { id: "ag_laptop_chatgpt_demo", title: "和 laptop 的 ChatGPT 对话：别让它改代码", running: true, cwd: "/home", lines: ownLines },
  // 它以前的对话，在右上角的历史里：一个标题写着第一句，一个是 12-26 以前开的（没写，看什么时候开的），已经收起来。
  { id: `ag_laptop_chatgpt_${(Date.now() - 2 * 86400_000).toString(36)}`, title: "和 laptop 的 ChatGPT 对话：记住我写 Python 用 ruff 检查", running: false, cwd: "/home", ago: 2 * 86400, lines: [
    demoInit("demo-own-2"), user("记住我写 Python 用 ruff 检查"), ...ownTool("ow1", "cc-agents remember laptop/chatgpt '写 Python 用 ruff 检查'", ownSaid("记住了")), ...ownText("ow2", "记住了，派给它的活都会带上这条。"),
  ] },
  { id: `ag_laptop_chatgpt_${(Date.now() - 9 * 86400_000).toString(36)}`, title: "和 ChatGPT 对话", running: false, archived: true, cwd: "/home", ago: 9 * 86400, lines: [
    demoInit("demo-own-3"), user("它最近做得怎么样？"), ...ownText("ow3", "最近 10 次有 9 次一遍过，返工的那次是漏跑了测试。"),
  ] },
  ...(scene === "agents-adding" ? [{ id: "ag_studio_grok_demo", title: "和 studio 的 Grok 对话：把 Grok 加到 studio 上", running: true, cwd: "/home", lines: [
    demoInit("demo-add"), user("把 Grok 加到 studio 上"), ...ADD_PARTS.slice(0, ADD_PARTS.indexOf((params.get("step") ?? "login") as "login") + 1).flatMap((part) => addPart(part, "studio/grok")),
  ] }] : []),
  // `?scene=agents-todo`：Claude 派 ChatGPT 改代码，停在审批卡片上（「设备」总览的“等你批准的派活”）。
  ...(scene === "agents-todo" ? [{ id: "dispatch", title: "重试逻辑抽成函数", running: true, lines: [
    user("把重试逻辑抽成一个函数，改代码交给 ChatGPT。"),
    assistant("d1", [{ type: "tool_use", id: "toolu_dispatch", name: "Bash", input: { command: DISPATCH_CMD, description: "派给 ChatGPT 改代码" } }]),
    JSON.stringify({ type: "control_request", request_id: "dispatch-ask", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: DISPATCH_CMD, description: "派给 ChatGPT 改代码" }, tool_use_id: "toolu_dispatch" } }),
  ] }] : []),
  ...["补充单元测试", "smoke test", "smoke test", "smoke test", "smoke test", "smoke test"].map((title, i) => ({ id: `old${i}`, title, running: false, lines: [user(title)] })),
  { id: "approval-side", title: "登录提示的措辞", parent: "approval", running: false, lines: [
    demoInit("demo-side"), user("两种登录失败用同一句提示，可以怎么写？"),
    assistant("side-answer", [{ type: "text", text: "可以写「账号或密码错误，请重新输入」。" }]),
    JSON.stringify({ type: "result", subtype: "success" }),
  ] },
  // `?scene=sides`：主对话（整理认证测试）有几个侧边对话，看右上角的历史：一个在等你批准，一个是几天前关掉的。
  ...(scene === "sides" ? [
    { id: "sides-1", title: "覆盖率现在是多少", parent: "rich", running: true, ago: 1500, lines: [
      demoInit("demo-sides-1"), user("覆盖率现在是多少？"),
      assistant("sd1", [{ type: "text", text: "主对话最近一次量到的是认证分支 **86%**。它这会儿还在跑完整测试，跑完会有新的数。" }]),
      JSON.stringify({ type: "result", subtype: "success" }),
    ] },
    { id: "sides-2", title: "写一份登录流程说明放到 docs", parent: "rich", running: true, ago: 5400, lines: [user("写一份登录流程说明，放到 docs。"), ...until(approval, '"can_use_tool"')] },
    { id: "sides-3", title: "两条分支为什么会泄露账号是否存在，给新来的同事讲一遍", parent: "rich", running: false, archived: true, ago: 3 * 86400, lines: [
      demoInit("demo-sides-3"), user("两条分支为什么会泄露账号是否存在？给新来的同事讲一遍。"),
      assistant("sd3", [{ type: "text", text: "提示不一样，外人试几个邮箱就能看出哪些注册过。" }]),
      JSON.stringify({ type: "result", subtype: "success" }),
    ] },
  ] : []),
];

let emit: (event: UiEvent) => void = () => {};

/**
 * 需要操作界面状态的场景。`?scene=queue`：运行中排了两条消息、拖入两个文件（一个在项目外）、输入框里一段长文字。
 * `?draft=long`：只放长文字，检查滚动条和发送按钮的位置。
 */
const DEVICE_CWDS = ["/mnt/laptop/d/demo-api", "/mnt/mac-mini/Users/dev/cchub", "/root/notes", "/mnt/laptop/d/demo-api", "/mnt/office-pc/e/billing", "/mnt/laptop/d/blog", "/mnt/laptop/d/shop", "/mnt/laptop/e/video"];
// `?fold=1`：侧栏的项目组全部收起（常用的样子），看收起时还能找到最近的会话。
if (params.get("fold") === "1") localStorage.setItem("cchub.collapsedProjects", JSON.stringify([...new Set(DEVICE_CWDS)]));

export function setupDemo(store: Store): void {
  // `?view=bots`：打开 bot 视图，默认选每日热门（`&bot=<键>` 选别的，`&bot=` 不选）；假 bot 在 demoBots.ts。
  if (params.get("view") === "bots") {
    const bot = params.has("bot") ? params.get("bot") : "@demo-trending";
    if (bot) store.openBot(bot);
    else store.clickView("bots", false);
  }
  if (params.get("pane") === "side") {
    if (!params.has("s")) store.select("approval");
    store.openPane("side");
  }
  // `?view=agents`：打开设备 / 智能体配置页（`&agent=<key>|auto|log|changes` 选中一项）；假数据和场景参数在 demoAgents.ts。
  if (params.get("view") === "agents") {
    store.clickView("agents", false);
    const agent = params.get("agent");
    if (agent) store.agents.select(agent);
    const layer = params.get("layer");
    if (layer) store.agents.openLayer(layer);
  }
  // 「服务器」窗格的走势图：先放 10 分钟的记录，截图时不用真等。
  store.hostLoad.history = Array.from({ length: 119 }, (_, i) => {
    const load = demoHostLoad();
    return { at: Date.now() - (120 - i) * 5000, cpu: load.cpu_permille / 10, mem: ((load.mem_total_mb - load.mem_available_mb) / load.mem_total_mb) * 100 };
  });
  const long = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 行：补充说明，输入框变高后滚动条和发送按钮的位置。`).join("\n");
  // 草稿要在输入框挂载前写好：无头浏览器的虚拟时钟到点就截图，之后的重画赶不上。
  const key = params.get("s") ?? NEW_DRAFT;
  // `?draft=long` 是一段长文字，别的照写（`?draft=%40` 是一个 @）。
  const draft = params.get("draft");
  store.setDraft(key, scene === "queue" || draft === "long" ? long : draft ?? "");
  // 项目内一个；项目外同设备的一个（自动挂载所在目录后可读）；盘符根目录下的一个（不挂整个盘，标黄）。
  if (scene === "queue") store.dropFiles(key, ["D:\\work\\src\\auth.py", "C:\\Users\\me\\Desktop\\需求说明.docx", "D:\\notes.txt"], "/mnt/laptop/d/work");
  // 缩小过的一张（悬停预览里标出原图尺寸）和原尺寸的一张。
  if (key === "images") {
    store.addImages(key, [
      { id: "shot", ...SHOT, width: 200, height: 120, originalWidth: 2400, originalHeight: 1440 },
      { id: "chart", ...CHART, width: 64, height: 64, originalWidth: 64, originalHeight: 64 },
    ]);
  }
  setTimeout(() => {
    const session = store.sessions.get(key);
    if (scene === "queue" && session) {
      store.enqueue(session, "顺便看下 CI 日志里为什么慢", "insert");
      store.enqueue(session, "这一轮结束后把改动提交了，提交信息写清楚改了哪些接口", "wait");
      store.enqueue(session, "然后跑一遍完整测试", "wait");
    }
  }, 600);
}

/** 假的本机缓存。`?cache=fail`：改位置失败（看错误提示）；“选文件夹”总是选中 `D:\cchub-cache`。 */
const demoCache = { path: "C:\\Users\\me\\AppData\\Local\\dev.anziron.cchub\\cache", bytes: 186_400_000, limit: 2 * 1024 ** 3, movable: true };

export const demoHub: Hub = {
  connect: async () => (scene === "conn" ? "disconnected" : "connected"),
  onEvent: async (handler) => { emit = (event) => handler([event]); },
  cache: async (op, limit) => {
    if (op === "move" && params.get("cache") === "fail") throw "不能放在现在的缓存文件夹里面";
    if (op === "clear") demoCache.bytes = 0;
    if (op === "move") demoCache.path = "D:\\cchub-cache";
    if (op === "limit" && limit) {
      demoCache.limit = limit;
      demoCache.bytes = Math.min(demoCache.bytes, limit);
    }
    return { ...demoCache };
  },
  send: async (msg) => {
    if (msg.type === "devices") {
      setTimeout(() => emit({ type: "devices", error: null, devices: [
        { name: "laptop", os: "windows", online: true },
        { name: "office-pc", os: "windows", online: false },
        { name: "mac-mini", os: "macos", online: true },
      ] }), 100);
      return;
    }
    if (msg.type === "browse") {
      if (!msg.device) emit({ type: "browse", device: null, path: null, parent: null, entries: ["laptop", "office-pc"], error: null });
      // 服务器本机（hubd 自己列目录）：从 /root 开始。
      else if (msg.device === "@server") {
        const path = msg.path ?? "/root";
        emit({ type: "browse", device: msg.device, path, parent: path === "/" ? null : path.replace(/\/[^/]*$/, "") || "/", entries: ["notes", "scripts", "work"].map((name) => `${path.replace(/\/$/, "")}/${name}`), error: null });
      }
      else if (msg.device === "office-pc") emit({ type: "browse", device: msg.device, path: null, parent: null, entries: [], error: "读取目录失败：设备离线、没有权限或路径不存在" });
      else if (!msg.path) emit({ type: "browse", device: msg.device, path: null, parent: null, entries: ["C:\\", "D:\\"], error: null });
      else emit({ type: "browse", device: msg.device, path: msg.path, parent: msg.path.length > 3 ? "D:\\" : null, entries: ["cchub", "demo-api", "docs-site"].map((name) => `${msg.path!.replace(/\\$/, "")}\\${name}`), error: null });
    } else if (msg.type === "task_output") {
      const text = scene === "tasks"
        ? Array.from({ length: 400 }, (_, i) => `[${i}] ${"building module ".repeat(1 + (i % 12))}`).join("\n")
        : msg.path === COLLAB_OUT
          ? "[13:31:40] 在 laptop 上运行 chatgpt（只读，每条命令逐条把关，gpt-6.1-sol / high），派活编号 20261215-133140-5e2d7f，日志 .cc/chatgpt.log\n"
          : "tick 1\ntick 2\n构建完成\n";
      emit({ type: "task_output", path: msg.path, text, error: null });
    } else if (msg.type === "usage") {
      // 假统计：最近 120 天，工作日多、周末少，三个模型加一个零星的。
      const today = new Date();
      const days = Array.from({ length: 120 }, (_, i) => {
        const date = new Date(today.getTime() - (119 - i) * 86400000);
        const weekend = date.getDay() === 0 || date.getDay() === 6;
        const seed = (i * 37) % 11;
        // 今天总有数据，“今天”范围能看到按小时的柱子（到当前小时为止，起伏不同）。
        const isToday = i === 119;
        const messages = scene === "usage-empty" ? 0 : isToday ? 96 : (weekend && seed < 7) || seed === 3 ? 0 : 40 + seed * 30 + (i % 5) * 25;
        const hours = isToday
          ? Array.from({ length: 24 }, (_, h) => (h <= today.getHours() && h >= 8 ? 2 + ((h * 7) % 9) : 0))
          : Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 22 && messages ? Math.round(messages / 14) : 0));
        const models = messages ? demoModels(messages, { "claude-opus-5-5": 3200, "claude-sonnet-5-5": 1200, "claude-haiku-5-5": (seed % 3) * 300, ...(seed > 8 ? { "claude-fable-5-2": 200 } : {}) }) : {};
        return {
          date: new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10),
          messages, sessions: messages ? 1 + (seed % 4) : 0,
          input: messages * 3, output: messages * 900, cacheWrite: messages * 4000, cacheRead: messages * 60000,
          models,
          projects: messages ? { "/mnt/pc/d/demo-api": Math.round(messages * 0.6), "/mnt/mac-mini/Users/dev/cchub": Math.round(messages * 0.3), "/root/team-handbook-and-meeting-notes": Math.round(messages * 0.1) } : {},
          projectTokens: scene === "usage-old" ? undefined : demoProjectTokens(models),
          hours,
          hourTokens: isToday ? {
            "claude-opus-5-5": hours.map((n) => n * 52000),
            "claude-sonnet-5-5": hours.map((n, h) => (h % 3 ? n * 18000 : 0)),
            "claude-haiku-5-5": hours.map((n, h) => (h % 4 === 1 ? n * 6000 : 0)),
          } : undefined,
        };
      }).filter((d) => d.messages);
      setTimeout(() => emit({ type: "usage", stats: JSON.stringify({ version: 2, generatedAt: Math.floor(Date.now() / 1000) - 120, tzOffset: 480, days }), error: scene === "usage-error" ? "统计命令没有安装，或运行超时" : null }), 300);
    } else if (msg.type === "agents") {
      demoAgents(msg.op, msg.body, scene, emit);
    } else if (msg.type === "host_load") {
      // `?scene=load-old`：旧 hubd 不认识这个请求（会话栏照旧只显示可用内存，窗格提示升级）。
      if (scene === "load-old") emit({ type: "error", session: null, message: "无法解析消息：unknown variant `host_load`, expected one of `start`, `list`" });
      else emit({ type: "host_load", load: demoHostLoad(), error: null });
    } else if (msg.type === "images") {
      // 行号就是演示里的 seq。用 queueMicrotask 回：无头截图的虚拟时钟跑在定时器前面，延迟回复会一直停在加载中。
      if (scene === "images-old") emit({ type: "error", session: null, message: "无法解析消息：unknown variant `images`, expected one of `start`, `list`" });
      else {
        const images = msg.session === "photos" ? DEMO_IMAGES.get(msg.seq) : undefined;
        const reply = { type: "images" as const, session: msg.session, seq: msg.seq };
        queueMicrotask(() => emit(images ? { ...reply, images, error: null } : { ...reply, images: [], error: "这一行里没有图片" }));
      }
    } else if (msg.type === "mount") {
      emit({ type: "mounted", device: msg.device, path: msg.path, cwd: `/mnt/${msg.device}/${msg.path[0].toLowerCase()}/${msg.path.slice(3).replaceAll("\\", "/")}`, error: null });
    } else if (msg.type === "input" && msg.session.startsWith("@")) {
      demoBotInput(msg.session, msg.id, msg.line, emit);
    } else if (msg.type === "start") {
      const existing = SESSIONS.find((s) => s.id === msg.session);
      if (existing) {
        existing.running = true;
        existing.archived = false;
      } else {
        SESSIONS.push({ id: msg.session, title: msg.title ?? "未命名会话", cwd: msg.cwd ?? undefined, parent: msg.parent ?? undefined, running: true, lines: [demoInit(crypto.randomUUID())] });
      }
    } else if (msg.type === "rename") {
      const session = SESSIONS.find((s) => s.id === msg.session);
      if (session) session.title = msg.title;
    } else if (msg.type === "archive") {
      const session = SESSIONS.find((s) => s.id === msg.session);
      if (session) {
        session.archived = msg.archived;
        if (msg.archived) session.running = false;
      }
    } else if (msg.type === "input") {
      const request = JSON.parse(msg.line);
      // 和 hubd 一样对每条 input 回执，不然界面一直“发送中”。
      queueMicrotask(() => emit({ type: "ack", session: msg.session, id: msg.id, error: null }));
      if (request.type === "user" && ownChatOf(msg.session)) ownReply(msg.session, msg.line);
      if (request.response?.request_id === "own-add") addReply(msg.session, ownChatOf(msg.session)!, ["check", "done"]);
      if (request.request?.subtype === "initialize") {
        const models = [
          { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", description: "Opus 5.5 · Best for everyday, complex tasks", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
          { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "For complex work and everyday tasks", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
          { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Most efficient for simpler tasks", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
          { value: "fable", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1", description: "For your toughest challenges", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
          { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Fastest for quick answers", supportedEffortLevels: ["low", "medium", "high"] },
        ];
        const commands = [
          { name: "compact", description: "压缩对话，释放上下文", argumentHint: "<可选说明>" },
          { name: "context", description: "查看上下文占用", argumentHint: "" },
          { name: "usage", description: "查看额度", argumentHint: "" },
          { name: "review", description: "审查当前改动", argumentHint: "" },
          ...Array.from({ length: 20 }, (_, i) => ({ name: `skill-${i}`, description: `示例技能 ${i}`, argumentHint: "" })),
        ];
        emit({ type: "event", session: msg.session, class: "durable", seq: 0, payload: JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: request.request_id, response: { models, commands } } }) });
      } else if (request.request?.subtype === "cancel_async_message") {
        // 撤回插入的消息：马上回复撤回成功；`?cancel=late` 回复来不及（看“已交给 Claude”），`?cancel=pending` 不回复（看“撤回中…”）。
        // 不用定时器延迟回复：无头浏览器的虚拟时钟里它可能到截图时还没触发。
        const mode = params.get("cancel");
        if (mode !== "pending") {
          const reply = { type: "control_response", response: { subtype: "success", request_id: request.request_id, response: { cancelled: mode !== "late" } } };
          queueMicrotask(() => emit({ type: "event", session: msg.session, class: "durable", seq: 0, payload: JSON.stringify(reply) }));
        }
      }
    } else if (msg.type === "list") {
      const now = Math.floor(Date.now() / 1000);
      emit({
        type: "sessions",
        mem_available_mb: 412,
        // ?scene=devices：会话分到几台设备和服务器上，看侧栏的设备分段
        sessions: SESSIONS.map((s, i) => ({ id: s.id, title: s.title, parent: s.parent, cwd: s.cwd ?? (scene === "devices" ? DEVICE_CWDS[i % DEVICE_CWDS.length] : "/mnt/laptop/d/demo-api"), running: s.running, updated: now - (s.ago ?? i * 60), active: now - (s.ago ?? i * 60), archived: s.archived ?? false })),
        bots: demoBots(scene),
        // `?scene=side-old`：旧 hubd 不说支持分叉，侧边对话提示升级、发不出去。
        features: scene === "side-old" ? undefined : ["fork"],
      });
    } else if (msg.type === "attach" && msg.session.startsWith("@")) {
      demoBotAttach(msg.session, scene, emit);
    } else if (msg.type === "attach") {
      // `?scene=syncing`：一直停在同步中（只回 attached、不回 synced），看锁住的卡片和底部提示。
      if (scene === "syncing") emit({ type: "attached", session: msg.session, live: 1_000_000 });
      const session = SESSIONS.find((s) => s.id === msg.session);
      // 长会话分批到达，和真实连接一样边收边画。
      if (msg.session === "long") {
        const lines = session?.lines ?? [];
        const batch = (from: number) => {
          lines.slice(from, from + 15).forEach((payload, i) => emit({ type: "event", session: msg.session, class: "durable", seq: from + i, payload }));
          if (from + 15 < lines.length) setTimeout(() => batch(from + 15), 16);
        };
        batch(0);
      } else {
        // `?perm=bypassPermissions`：会话开头多一条带这个权限模式的 init（看输入框里“跳过权限”的提醒）。
        const perm = params.get("perm");
        const lines = perm && session ? [JSON.stringify({ type: "system", subtype: "init", session_id: session.id, permissionMode: perm }), ...session.lines] : session?.lines ?? [];
        lines.forEach((payload, i) => emit({ type: "event", session: msg.session, class: "durable", seq: i, payload }));
      }
      const event = (o: unknown) => emit({ type: "event", session: msg.session, class: "durable", seq: 0, payload: JSON.stringify(o) });
      const hours = Math.floor(Date.now() / 1000) + 7200;
      event({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.34, resetsAt: hours }, seven_day: { utilization: 0.86, resetsAt: hours + 400000 }, seven_day_overage_included: { utilization: 0.12, resetsAt: hours + 300000 } } } });
      event({ type: "assistant", message: { id: "usage", usage: { input_tokens: 2, cache_read_input_tokens: 240000, cache_creation_input_tokens: 4000 }, content: [] } });
      if (msg.session === "rich") {
        // 这一轮的实时 token：一条已结束的消息 + 正在生成的片段。
        event({ type: "stream_event", event: { type: "message_delta", delta: {}, usage: { output_tokens: 1840 } } });
        event({ type: "stream_event", event: { type: "message_start", message: { id: "live" } } });
        event({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "x".repeat(1400) } } });
        event({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "运行完整测试 npm test" }, { task_id: "b2", task_type: "local_bash", description: "构建桌面端" }, { task_id: "b3", task_type: "local_bash", description: "Run read-only ChatGPT test task in background" }] });
        event({ type: "system", subtype: "task_notification", task_id: "b3", status: "stopped", output_file: "/tmp/claude-0/x/tasks/b3.output" });
        event({ type: "system", subtype: "task_notification", task_id: "b2", status: "completed", summary: "构建完成", output_file: "/tmp/claude-0/x/tasks/b2.output" });
      }
      // `?scene=tasks`：后台任务很多、描述很长、输出几百行，用来检查弹窗不会撑出可见区域。
      if (msg.session === "rich" && scene === "tasks") {
        const many = Array.from({ length: 40 }, (_, i) => ({ task_id: `m${i}`, task_type: i % 3 ? "local_bash" : "local_agent", description: `第 ${i} 个任务 ${"运行很长的构建命令 ".repeat(1 + (i % 6))}` }));
        event({ type: "system", subtype: "background_tasks_changed", tasks: many });
        many.slice(0, 15).forEach((task) => event({ type: "system", subtype: "task_notification", task_id: task.task_id, status: "completed", summary: "完成", output_file: `/tmp/claude-0/x/tasks/${task.task_id}.output` }));
      }
      if (scene === "offline") emit({ type: "device", session: msg.session, online: false });
      if (session?.parent && scene !== "syncing") emit({ type: "synced", session: msg.session });
    }
  },
};
