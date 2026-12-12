// 开发时的假登记表（demo.ts 用）：两台设备、几个执行器、十来条覆盖各状态的派活记录、一条排队的活。
// `?view=agents` 打开配置页（`&agent=laptop/codex|auto|log` 选中一项）；`?scene=agents-old` 旧 hubd 不认识这个请求；
// `?scene=agents-empty` 登记表是空的；`?scene=agents-error` 改配置总是失败；`?scene=agents-broken` 登记表读不出（带提示）。
// 改配置会改这里的数据；回复用 queueMicrotask（无头截图的虚拟时钟跑在定时器前面，延迟回复会一直停在读取中）。
import type { UiEvent } from "./generated/UiEvent.ts";

const MIN = 60_000;
const now = Date.now();
const iso = (agoMinutes: number) => new Date(now - agoMinutes * MIN).toISOString().replace(/\.\d{3}Z$/, "Z");

type Obj = Record<string, unknown>;

const efforts = ["low", "medium", "high", "xhigh"];

const agents: Obj[] = [
  {
    key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "", effort: "", efforts,
    models: [
      { id: "gpt-6.1-sol", notes: "复杂任务的默认选择" },
      { id: "gpt-6.1-mini", notes: "快、便宜，适合找文件、批量小改" },
      { id: "gpt-6-codex", notes: "长时间改代码时更稳" },
    ],
    notes: "主力执行器：只读调查和跨文件改动都可以。大任务先拆开再派。", scratch: "D:\\scratch\\public", online: true, login: "已登录",
    stats: { total: 9, done: 6, failed: 1, review_pass: 4, review_fail: 1 },
  },
  {
    key: "desktop/codex", device: "desktop", exec: "codex", enabled: true, model: "gpt-6.1-mini", effort: "medium", efforts,
    models: [{ id: "gpt-6.1-sol", notes: "复杂任务的默认选择" }, { id: "gpt-6.1-mini", notes: "快、便宜，适合找文件、批量小改" }],
    notes: "", scratch: "", online: false, login: "已登录",
    stats: { total: 3, done: 1, failed: 1, review_pass: 0, review_fail: 0 },
  },
  {
    key: "desktop/cursor", device: "desktop", exec: "cursor", enabled: false, model: "", effort: "", efforts: [],
    models: [{ id: "auto", notes: "由 cursor 自己挑模型" }],
    notes: "还没登录，先别用。", scratch: "", online: false, login: "未登录",
    stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 },
  },
];

const SUMMARY = `**结论**：登录失败的根因是令牌刷新那一步没带上租户。

1. \`auth/refresh.py\` 第 42 行取的是全局配置，没取当前租户
2. 重试时用了过期的令牌，所以第二次也失败

| 位置 | 现象 |
|---|---|
| \`auth/refresh.py:42\` | 租户为空 |
| \`auth/retry.py:17\` | 复用旧令牌 |

建议先改第一处，再补一条回归测试：

\`\`\`python
def test_refresh_uses_current_tenant():
    ...
\`\`\``;

const record = (id: string, agent: string, ago: number, extra: Obj): Obj => ({ id, agent, at: iso(ago), updated: iso(ago - 1), origin: "cc-exec", ...extra });

const records: Obj[] = [
  record("20261212-143012-a1c9e0", "laptop/codex", 4, { status: "started", mode: "ro", task_type: "只读调查", task: "查一下 CI 里为什么偶尔超时", project: "laptop:D:\\demo-api", model: "gpt-6.1-sol", effort: "high" }),
  record("20261212-141500-b7d311", "desktop/codex", 38, { status: "queued", queued: true, mode: "ro", task_type: "只读调查", task: "统计各模块的测试覆盖率", project: "desktop:E:\\billing", expires: iso(-1380) }),
  record("20261212-091755-8004f1", "laptop/codex", 330, { status: "done", mode: "ro", task_type: "只读调查", task: "登录失败的根因\n（任务单第二行不显示在列表里）", project: "laptop:D:\\demo-api", model: "gpt-6.1-sol", effort: "high", duration_s: 41, cost_usd: 0.12, summary: SUMMARY, review: "pass", review_note: "和我自己查到的一致，已按它改。", session: "rich" }),
  record("20261212-083000-c10aa2", "laptop/codex", 400, { status: "done", mode: "rw", task_type: "改代码", task: "把重试逻辑抽成一个函数", project: "laptop:D:\\demo-api", model: "gpt-6-codex", effort: "medium", duration_s: 312, cost_usd: 0.86, summary: "改了 `auth/retry.py`，抽出 `with_retry()`，测试全绿。", review: "fail", review_note: "漏改了一处调用，返工后才通过。" }),
  record("20261211-221000-d2e5f7", "laptop/codex", 960, { status: "failed", mode: "ro", task_type: "只读调查", task: "对比两个依赖版本的差异", project: "laptop:D:\\blog", duration_s: 7, summary: "执行器退出：额度不足。" }),
  record("20261211-190500-e91b04", "desktop/codex", 1190, { status: "expired", queued: true, mode: "ro", task_type: "只读调查", task: "列出所有没用到的导出", project: "desktop:E:\\billing", expires: iso(-10) }),
  record("20261211-120000-f0aa31", "laptop/codex", 1560, { status: "cancelled", mode: "ro", task_type: "只读调查", task: "找出重复的样式规则", project: "laptop:D:\\blog" }),
  record("20261211-093000-0b7c42", "laptop/codex", 1700, { status: "done", mode: "ro", task_type: "只读调查", task: "热门项目 example/awesome-agents 值不值得深挖", origin: "bot:demo-trending/dig", duration_s: 128, cost_usd: 0.31, summary: "不值得：只是链接合集，没有可复用的代码。", review: "pass" }),
  record("20261210-170000-1c8d53", "desktop/codex", 2400, { status: "done", mode: "ro", task_type: "只读调查", task: "盘点发票模块的接口", project: "desktop:E:\\billing", model: "gpt-6.1-mini", duration_s: 3720, cost_usd: 1.4, summary: "共 14 个接口，其中 3 个没有测试。" }),
  record("20261210-101500-2d9e64", "desktop/codex", 2950, { status: "failed", mode: "rw", task_type: "改代码", task: "升级构建工具", project: "desktop:E:\\billing", duration_s: 95, summary: "设备中途离线，没有改动。" }),
  record("20261209-150000-3eaf75", "laptop/codex", 3700, { status: "done", mode: "ro", task_type: "只读调查", task: "读一下新版本的迁移说明", project: "laptop:D:\\demo-api", duration_s: 59, cost_usd: 0.04, summary: "要改三处配置，详见迁移说明第 4 节。", review: "pass" }),
  record("20261205-110000-4fb086", "laptop/codex", 10000, { status: "done", mode: "ro", task_type: "只读调查", task: "旧的一条（跨周）", duration_s: 20, summary: "略。" }),
];

const queue: Obj[] = [
  { id: "20261212-141500-b7d311", agent: "desktop/codex", device: "desktop", exec: "codex", mode: "ro", title: "统计各模块的测试覆盖率", origin: "cc-exec", session: "rich", at: iso(38), expires: iso(-1380), online: false, expired: false },
];

const settings: Obj = { auto: false, daily_cap: 20, tz: "Asia/Shanghai", gate_model: "haiku" };
const choices = new Map<string, Obj | null>();

const listJson = (scene: string | null) =>
  JSON.stringify({
    version: 1,
    settings: scene === "agents-broken" ? { ...settings, broken: "registry.json 第 12 行不是合法的 JSON" } : settings,
    used_today: 3,
    agents: scene === "agents-empty" ? [] : agents,
  });

/** 改一个路径；不合格返回原因（和 `cc-agents hub set` 的话一样）。 */
function apply(path: string, value: unknown): string | null {
  if (path === "settings.auto") {
    if (typeof value !== "boolean") return "cc-agents: settings.auto 要是 true 或 false";
    settings.auto = value;
    return null;
  }
  if (path === "settings.daily_cap") {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1000) return `cc-agents: settings.daily_cap 不能设成 ${String(value)}`;
    settings.daily_cap = value;
    return null;
  }
  const m = /^agents\.(.+)\.(enabled|notes|model|effort)$/.exec(path);
  const agent = m && agents.find((a) => a.key === m[1]);
  if (!m || !agent) return `cc-agents: 不能改 ${path}`;
  if (m[2] === "enabled" && typeof value !== "boolean") return `cc-agents: ${path} 要是 true 或 false`;
  if (m[2] !== "enabled" && typeof value !== "string") return `cc-agents: ${path} 要是字符串`;
  agent[m[2]] = value;
  return null;
}

/** 处理一个 `agents` 请求（demo.ts 的假 hub 调用）。 */
export function demoAgents(op: string, body: string, scene: string | null, emit: (event: UiEvent) => void): void {
  // `?scene=agents-old`：旧 hubd 不认识这个请求。
  if (scene === "agents-old") {
    emit({ type: "error", session: null, message: "无法解析消息：unknown variant `agents`, expected one of `start`, `list`" });
    return;
  }
  const reply = (json: object | null, error: string | null = null) =>
    queueMicrotask(() => emit({ type: "agents", op, json: json ? JSON.stringify(json) : null, error }));
  const input = body ? (JSON.parse(body) as Obj) : {};
  switch (op) {
    case "list":
      queueMicrotask(() => emit({ type: "agents", op, json: listJson(scene), error: null }));
      break;
    case "log":
      reply({ version: 1, records: scene === "agents-empty" ? [] : records });
      break;
    case "queue":
      reply({ version: 1, items: scene === "agents-empty" ? [] : queue });
      break;
    case "set": {
      // `?scene=agents-error`：不管改什么都失败，看就近的错误提示。
      const error = scene === "agents-error" ? `cc-agents: ${String(input.path)} 不能保存，登记表文件只读` : apply(String(input.path), input.value);
      if (error) reply(null, error);
      else queueMicrotask(() => emit({ type: "agents", op, json: listJson(scene), error: null }));
      break;
    }
    case "session-get": {
      // `?collab=codex`：每个对话都已经在「协同」里指定了 codex（看按钮上的字和面板）。
      const preset = new URLSearchParams(location.search).get("collab") === "codex" ? { exec: "codex", model: "gpt-6.1-sol", effort: "high", fast: false } : null;
      const id = String(input.session);
      reply({ version: 1, session: input.session, value: choices.has(id) ? choices.get(id) ?? null : preset });
      break;
    }
    case "session-set":
      choices.set(String(input.session), (input.value as Obj | null) ?? null);
      reply({ version: 1, session: input.session, value: choices.get(String(input.session)) ?? null });
      break;
    default:
      reply(null, `cc-agents: 不认识的操作 ${op}`);
  }
}
