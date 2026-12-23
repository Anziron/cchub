// 开发时的假登记表（demo.ts 用）：两台设备和中枢、几个执行器（订阅、按量计费、停用、只接讨论）、托管记录、十来条覆盖各状态的
// 派活记录（含一场两轮的讨论）、一条排队的活。
// `?view=agents` 打开配置页（`&agent=laptop/codex|auto|log|changes` 选中一项）；`?scene=agents-old` 旧 hubd 不认识这个请求；
// `?scene=agents-empty` 登记表是空的；`?scene=agents-error` 改配置、撤销总是失败；`?scene=agents-broken` 登记表读不出（带提示）；
// `?scene=agents-paused` laptop 的 codex 连续失败暂停中（能马上恢复）；`?scene=agents-stale` 额度太旧；`?scene=agents-over` 额度到了 80%；
// `?scene=agents-todo` 总览里三种要你处理的各一件（暂停的 codex，加上 demo.ts 里一个等你批准派活的会话、默认就有的离线设备排队）；
// `?scene=agents-ok` 没有排队的活，总览“都正常”；`?scene=agents-off` codex、grok 都停用（「协同」选单里变灰）。`&layer=<项>` 打开第二层（智能体的 model，总览的 rules）。
// `?scene=agents-old-add` 服务器没给 addable_on / adding（没有“添加智能体”）。
// 添加（12-23）：点左栏的“添加智能体”选 studio，按秒走完整条；`?scene=agents-adding&agent=studio/grok` 停在一步上（`&step=install|login|check`，缺省 login）。
// 智能体页（12-22）：laptop/codex 记忆 12 条、调整 4 项、说过话；server/antigravity 刚加好；desktop/grok 停用；
// `?scene=agents-problem` 自检没过；`?scene=agents-old-page` 旧服务器没给这几样；`agents-asking` 它正在回答你、`agents-confirm`
// 等你点确认（这两个的对话在 demo.ts）。
// 输入框「协同」：`?collab=only|model|none` 每个对话一开始的样子（model 是手动选了 codex 和模型），`?autoassign=off` 新对话
// 默认关（默认开，和正式登记表一样）；
// `?people=1|2|3` 是参与者回复里带几个（3 个时 codex 在跑；选单不再显示）。
// 群聊（`?s=group`，12-16）：待批准 `approvals` 和点卡片 `decide`（`?decide=late` 回“已经在「派活」对话里定了”）。
// 改配置会改这里的数据；回复用 queueMicrotask（无头截图的虚拟时钟跑在定时器前面，延迟回复会一直停在读取中）。
import type { UiEvent } from "./generated/UiEvent.ts";

const MIN = 60_000;
const now = Date.now();
const iso = (agoMinutes: number) => new Date(now - agoMinutes * MIN).toISOString().replace(/\.\d{3}Z$/, "Z");

type Obj = Record<string, unknown>;

const efforts = ["low", "medium", "high", "xhigh"];
const quota = (windows: [string, number, number | null, number | null][], checkedAgo = 6, plan = "") => ({
  allowed: null, plan, checked_at: iso(checkedAgo),
  windows: windows.map(([name, used, minutes, resetIn]) => ({ name, used, minutes, resets_at: resetIn === null ? null : iso(-resetIn) })),
});
const seen = (extra: Obj): Obj => ({
  installed: true, version: "", login: "account", plan: "", provider: "", device_model: "", device_effort: "", install: "", quota: null,
  quota_error: "", relay_error: "", error: "", probed_at: iso(4), models_at: iso(4), ...extra,
});
const official = (id: string, desc: string, extra: Obj = {}) => ({ id, name: id.toUpperCase(), desc, efforts: ["low", "medium", "high", "xhigh"], default_effort: "low", notes: "", ...extra });
const stats = (total: number, done: number, failed: number, pass = 0, fail = 0) => ({ total, done, failed, review_pass: pass, review_fail: fail });

const agents: Obj[] = [
  {
    key: "laptop/codex", device: "laptop", exec: "codex", enabled: true, model: "gpt-6.1-sol", effort: "high", efforts, locked: ["effort", "model"], version: "0.177.4", billing: "subscription", pause: null, talk: true,
    tier: "write", company: true, works: true,
    models: [
      official("gpt-6.1-sol", "Fast, go-to model for coding and everyday work.", { notes: "复杂任务的默认选择" }),
      official("gpt-6-astra", "Most capable model for hard problems."),
      official("gpt-6-codex", "Long-running coding tasks.", { notes: "长时间改代码时更稳" }),
    ],
    notes: "主力执行器：只读调查和跨文件改动都可以。大任务先拆开再派。", scratch: "D:\\scratch\\public", online: true, login: "已登录",
    observed: seen({ version: "0.177.4", plan: "Plus", install: "npm", device_model: "gpt-6.1-sol", quota: quota([["5 小时", 34, 300, 130], ["每周", 62, 10080, 3 * 1440]], 6, "Plus") }),
    stats: stats(9, 6, 1, 4, 1),
  },
  {
    key: "desktop/codex", device: "desktop", exec: "codex", enabled: true, model: "gpt-6.1-mini", effort: "medium", efforts, locked: ["enabled", "model", "version"], version: "0.169.1", billing: "metered", pause: null, talk: true,
    tier: "write", company: true, works: true,
    models: [
      official("gpt-6.1-sol", "Fast, go-to model for coding and everyday work.", { notes: "复杂任务的默认选择", relay: true }),
      official("gpt-6.1-mini", "Smaller, faster and cheaper.", { notes: "快、便宜，适合找文件、批量小改", relay: true }),
      official("gpt-6-astra", "Most capable model for hard problems.", { relay: false }),
    ],
    notes: "", scratch: "", online: false, login: "已登录（API key）",
    observed: seen({ version: "0.169.1", login: "apikey", provider: "relay-a", install: "npm", probed_at: iso(300), models_at: iso(300) }),
    stats: stats(3, 1, 1),
  },
  {
    key: "desktop/grok", device: "desktop", exec: "grok", enabled: false, model: "grok-4.7", effort: "", efforts: [], locked: [], version: "", billing: "subscription", pause: null, talk: true,
    tier: "write", company: false, works: false,
    models: [{ id: "grok-4.7", name: "", desc: "", efforts: [], notes: "" }],
    notes: "", scratch: "", online: false, login: "已登录",
    observed: seen({ version: "2.0.21", plan: "Premium", probed_at: iso(300), quota: quota([["每周", 9, 10080, 2 * 1440]], 300, "Premium") }),
    stats: stats(0, 0, 0),
  },
  {
    key: "laptop/grok", device: "laptop", exec: "grok", enabled: true, model: "grok-4.7", effort: "", efforts: [], locked: [], version: "", billing: "subscription", pause: null, talk: true,
    tier: "write", company: false, works: false,
    models: [{ id: "grok-4.7", name: "", desc: "", efforts: [], notes: "" }],
    notes: "", scratch: "", online: true, login: "已登录",
    observed: seen({ version: "2.0.21", plan: "Free", quota: quota([["grok 额度", 11, null, 25 * 1440]], 6, "Free") }),
    stats: stats(2, 2, 0),
  },
  {
    key: "server/antigravity", device: "server", exec: "antigravity", enabled: true, removable: true, model: "", effort: "", efforts: ["low", "medium", "high", "xhigh", "max"], locked: [], version: "", billing: "subscription", pause: null, talk: true,
    tier: "write", company: false, works: true,
    models: ["neon-high", "neon-xhigh", "neon-medium", "neon-low", "carbon-high", "carbon-medium", "hydrogen-high", "hydrogen-low", "orchestrator", "sonnet-5.5"].map((m) => ({ id: `gemini-4-${m}`, name: "", desc: "", efforts: [], notes: "" })),
    notes: "", scratch: "", online: true, login: "已登录",
    observed: seen({ version: "1.5.30", probed_at: iso(6), quota: quota([["Gemini 每周", 1, 10080, 6 * 1440], ["Gemini 5 小时", 1, 300, 200], ["Claude / GPT 每周", 0, 10080, null], ["Claude / GPT 5 小时", 0, 300, null]]) }),
    stats: stats(2, 1, 0),
  },
];

// ---- 智能体页：能做什么、记忆、调整（文字照服务器的 lib/cc_policy.py 的 can、lib/cc_agents_page.py 的 said 抄） ----

const CAN_NOTES: Record<string, string> = {
  看项目: "只看你让它做的那个项目", 改代码: "改完由 Claude 检查一遍", 跑测试: "跑项目自己的测试", 上网查资料: "只查，不替你发东西", 回答问题: "在这里问，或者在别的对话里 @ 它",
  出主意: "Claude 拿不准时会问它的看法", 装软件: "会动到电脑上项目以外的东西", 往外发东西: "发出去就收不回来", 提交代码: "由 Claude 检查过再提交", 看电脑上的密码: "读密钥、登录文件一律拒",
  公司的项目: "代码会发到它那家公司的服务器上",
};
const ABOUT: Record<string, string> = { codex: "改代码、找代码里的问题", grok: "出主意、挑毛病", antigravity: "读很长的资料、讲清楚整个项目" };
const MEMORY: Record<string, string[]> = {
  "laptop/codex": [
    "你喜欢先看方案，再让它动手", "demo-api 的测试要先把数据库起起来", "改界面前先截一张现在的图", "提交说明用中文写", "blog 的图片放在 static 目录", "接口改了要同时改文档", "别动自动生成的文件",
    "报错先给原文，再讲原因", "demo-api 的登录有两套，改一套要看另一套", "能用现成的库就不自己写", "一次只改一件事", "跑完测试把失败的列出来",
  ],
};
/** 刚装好时和默认不一样的；“调整”拿现在的和它比。 */
const FIRST: Record<string, Obj> = { "laptop/codex": { tier: "read", company: false } };
const said = (field: string, value: unknown): string =>
  field === "tier" ? (value === "read" ? "项目只能看，不能改" : "可以改代码") : field === "company" ? (value ? "可以做公司的项目" : "公司的项目你点名才做") : field === "model" ? `模型用 ${String(value)}` : `思考深度 ${String(value)}`;

function pageOf(a: Obj, scene: string | null): Obj {
  if (scene === "agents-old-page") return {};
  const key = String(a.key), write = a.tier === "write";
  const problem = scene === "agents-problem" && key === "laptop/codex" ? "没拦住它读项目外的文件" : "";
  const [go, ask, no] = a.works && !problem
    ? [["看项目", ...(write ? ["改代码", "跑测试"] : []), "上网查资料"], ["装软件", "往外发东西"], [...(write ? [] : ["改代码"]), "提交代码", "看电脑上的密码"]]
    : [["回答问题", "出主意"], [], ["看项目", "改代码", "上网查资料"]];
  if (a.works && !problem) (a.company ? go : no)!.push(a.company ? "公司的项目" : "公司的项目（除非你点名）");
  const first: Obj = { tier: "write", company: a.company, ...FIRST[key] };
  return {
    about: ABOUT[String(a.exec)], problem,
    can: [["go", go], ["ask", ask], ["no", no]].map(([k, texts]) => ({ key: k, items: (texts as string[]).map((text) => ({ text, note: CAN_NOTES[text.replace(/（.*/, "")] })) })),
    memory: (MEMORY[key] ?? []).map((text, i) => ({ text, from: i % 4 === 1 ? "review" : "user" })),
    adjusted: [
      ...["tier", "company"].filter((f) => a[f] !== first[f]).map((f) => ({ field: f, text: said(f, a[f]), was: said(f, first[f]) })),
      ...["model", "effort"].filter((f) => a[f] && (a.locked as string[]).includes(f)).map((f) => ({ field: f, text: said(f, a[f]), was: "Claude 自己选" })),
    ],
  };
}

/** 在专属对话里改一项（demo.ts 的假回话）：返回 `cc-agents set` 那样的一行。 */
export function demoTune(key: string, field: string, value: unknown, why: string): string {
  const agent = agents.find((a) => a.key === key)!;
  changes.unshift({ id: `c-demo-${changes.length}`, at: iso(0), path: `agents.${key}.${field}`, old: agent[field], new: value, by: "cli", session: "demo", why });
  agent[field] = value;
  return JSON.stringify({ ok: true, path: `agents.${key}.${field}`, value, said: said(field, value) });
}

const devices: Obj[] = [
  { name: "desktop", os: "windows", online: false, probed_at: iso(300), error: "", found: [] },
  { name: "laptop", os: "windows", online: true, probed_at: iso(4), error: "", found: [] },
  { name: "server", os: "linux", online: true, probed_at: iso(6), error: "", found: [] },
  { name: "studio", os: "macos", online: true, probed_at: iso(4), error: "", found: [] },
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

// 一场两轮的讨论：第一轮问了三家，第二轮追问两家（反重力还在答）。
const TALK = "t-20261214-101500-9f3c2a";
const Q1 = `桌面客户端的本机缓存：按会话分文件存，还是全放进一个 SQLite 文件？
背景：只有一个人用，会话几百个，每个几 MB 到几十 MB；要能按会话清理、搬目录。
请各说一个最主要的优点，再给出你的选择，不超过 150 字。`;
const Q2 = "接着上一轮：如果以后要在所有会话里搜索文字，你的选择会变吗？一句话。";
const answers1 = [
  { agent: "laptop/codex", record: `${TALK}-1-1`, status: "done", model: "gpt-6.1-sol", effort: "low", duration_s: 14, at: iso(24), error: "",
    text: "**按会话分文件**。\n\n- 分文件：清理、搬目录就是删文件、挪文件，坏一个不牵连别的。\n- SQLite：跨会话查询快。\n\n单人本机缓存没有复杂查询，简单更重要。" },
  { agent: "laptop/grok", record: `${TALK}-1-2`, status: "done", model: "grok-4.7", effort: "", duration_s: 34, at: iso(23), error: "",
    text: "结论：**选 SQLite**。分文件的优点是会话隔离；SQLite 写入原子、便于列表和搜索。若只整段存取、从不跨会话查，分文件更简单。" },
  { agent: "server/antigravity", record: `${TALK}-1-3`, status: "done", model: "gemini-4-neon-high", effort: "", duration_s: 31, at: iso(23), error: "",
    text: "选**按会话分文件**：按会话清理和搬目录是硬需求，文件系统天然支持；SQLite 的优势在跨会话检索，这里用不上。" },
];
const answers2 = [
  { agent: "laptop/codex", record: `${TALK}-2-1`, status: "done", model: "gpt-6.1-sol", effort: "low", duration_s: 9, at: iso(14), error: "",
    text: "不变：搜索可以另建一个可重建的索引文件，缓存本身仍按会话分文件。" },
];
const talk: Obj = {
  version: 1, id: TALK, session: "rich", created: iso(25), updated: iso(14),
  rounds: [
    { round: 1, at: iso(25), question: Q1, agents: answers1.map((a) => a.agent), answers: answers1 },
    { round: 2, at: iso(15), question: Q2, agents: ["laptop/codex", "server/antigravity"], answers: answers2 },
  ],
};
const talkRecord = (a: Obj, round: number, ago: number, question: string, status = String(a.status)) =>
  record(String(a.record), String(a.agent), ago, { status, mode: "ro", task_type: "讨论", task: round > 1 ? `${Q1.split("\n")[0]}（第 ${round} 轮）` : question.split("\n")[0], talk: TALK, model: a.model, duration_s: a.duration_s, summary: a.text, session: "rich" });

const records: Obj[] = [
  record("20261212-143012-a1c9e0", "laptop/codex", 4, { status: "started", mode: "ro", task_type: "只读调查", task: "查一下 CI 里为什么偶尔超时", project: "laptop:D:\\demo-api", model: "gpt-6.1-sol", effort: "high", session: "rich" }),
  record(`${TALK}-2-2`, "server/antigravity", 15, { status: "started", mode: "ro", task_type: "讨论", task: `${Q1.split("\n")[0]}（第 2 轮）`, talk: TALK, session: "rich" }),
  talkRecord(answers2[0]!, 2, 15, Q2),
  ...answers1.map((a) => talkRecord(a, 1, 25, Q1)),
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

const managedChange = (id: string, ago: number, path: string, old: unknown, value: unknown, source: string, reason: string): Obj => ({ id, at: iso(ago), path, old, new: value, by: "managed", source, reason });
const ids = (list: Obj[]) => list.map((m) => ({ id: m.id }));
const changes: Obj[] = [
  { id: "c20261214-08", at: iso(8), path: "agents.laptop/codex.tier", old: "read", new: "write", by: "cli", session: "demo", why: "让它可以改代码" },
  { id: "c20261214-07", at: iso(9), path: "agents.laptop/codex.memory", old: null, new: "你喜欢先看方案，再让它动手", by: "cli", session: "demo", why: "记住：我喜欢先看方案，再让它动手" },
  managedChange("c20261214-06", 12, "agents.laptop/codex.model", "gpt-6-codex", "gpt-6.1-sol", "codex model/list", "跟官方推荐的默认模型（原来是 gpt-6-codex）"),
  managedChange("c20261214-05", 12, "agents.laptop/codex.models", [...ids((agents[0]!.models as Obj[]).slice(1)), { id: "gpt-6-luna" }], agents[0]!.models, "codex model/list", "按官方模型清单同步：新增 gpt-6.1-sol，去掉 gpt-6-luna"),
  managedChange("c20261214-04", 40, "agents.laptop/codex.version", "0.169.1", "0.177.4", "npm @openai/codex", "升级 codex 0.169.1 → 0.177.4（发布满 1 天，设备上没在用；装完自检通过）"),
  { id: "c20261214-03", at: iso(180), path: "agents.desktop/codex.version", old: "0.177.4", new: "0.169.1", by: "ui", undo: "c20261214-02", reason: "撤销升级：设备空闲时装回 0.169.1（15 分钟内），之后固定在这个版本，交回托管就接着自动升" },
  managedChange("c20261214-02", 240, "agents.desktop/codex.version", "0.169.1", "0.177.4", "npm @openai/codex", "升级 codex 0.169.1 → 0.177.4（发布满 1 天，设备上没在用；装完自检通过）"),
  { id: "c20261213-01", at: iso(1500), path: "agents.desktop/cursor", old: "registered", new: "removed", by: "cli", reason: "从登记表里删掉" },
  managedChange("c20261213-00", 1510, "agents.laptop/grok", null, "added", "probe", "探测到新的执行器，已登录，自动登记并启用"),
  { id: "c20261212-09", at: iso(2900), path: "agents.desktop/codex.enabled", old: true, new: false, by: "ui" },
  { at: iso(3000), path: "settings.daily_cap", old: 30, new: 20, by: "ui" },
];

const params = () => new URLSearchParams(location.search);
// `?autoassign=off`：新对话默认关「协同」（没设过的对话、新会话页显示“已关”）。
const settings: Obj = { auto: params().get("autoassign") !== "off", tz: "Asia/Shanghai", gate_model: "haiku" };
const choices = new Map<string, Obj | null>();

/** 场景：在登记表的副本上改几处（暂停、额度太旧、额度到 80%、codex 和 grok 都停用）。 */
function sceneAgents(scene: string | null): Obj[] {
  if (scene === "agents-empty") return [];
  if (scene === "agents-off") return agents.map((a) => (a.exec === "codex" || a.exec === "grok" ? { ...a, enabled: false } : a));
  return agents.map((a) => {
    if (a.key !== "laptop/codex") return a;
    const o = a.observed as Obj;
    if ((scene === "agents-paused" || scene === "agents-todo") && !resumed) return { ...a, pause: PAUSED };
    if (scene === "agents-stale") return { ...a, observed: { ...o, quota: { ...(o.quota as Obj), checked_at: iso(170) } } };
    if (scene === "agents-over") return { ...a, observed: { ...o, quota: quota([["5 小时", 45, 300, 130], ["每周", 86, 10080, 2 * 1440]], 6, "Plus") } };
    return a;
  });
}
const PAUSED = { kind: "failures", reason: "连续 3 次派活失败，暂停 1 小时；最近一次：执行器退出：额度不足。", at: iso(20), until: iso(-40) };
/** `?scene=agents-paused` 里点了“马上恢复”。 */
let resumed = false;

const DEMO_NAMES = {"antigravity": {"shown": "Antigravity", "aliases": ["antigravity", "gemini", "反重力", "agy"]}, "codex": {"shown": "ChatGPT", "aliases": ["codex", "chatgpt"]}, "grok": {"shown": "Grok", "aliases": ["grok"]}};
const DEMO_RULES = [{"key": "read", "title": "只读调查", "text": "自动派。任一额度窗口用到 80% 出审批卡片，恢复后接着派（12-17 起没有每天上限）"}, {"key": "talk", "title": "讨论", "text": "自动问，算只读，一次最多 3 家；对方只看得到发过去的文字，服务器上的能上网、能只读看当前项目"}, {"key": "edit", "title": "改代码", "text": "派给服务器上的：判官看你的原话和任务单，同意就派、不同意不派、拿不准问你，干活时每条命令把关；派给设备上的每次出审批卡片（设备上还没有逐条把关）。派活前后都存快照，改坏了能一条命令退回"}, {"key": "project", "title": "按项目", "text": "每个项目设别家能改 / 只能看 / 不碰；没设过的项目，改代码前先问你一次并记住；你点名的照派，提醒一句"}, {"key": "company", "title": "公司项目", "text": "只给你在设备页放行了「公司项目」的那家；你点名的照派"}, {"key": "send", "title": "往外发、用凭据连别的系统", "text": "别家干活时要做这两类事，一律出卡片问你"}, {"key": "metered", "title": "按量计费、暂停中", "text": "按量计费（API key）的出审批卡片；暂停中的不派，恢复后接着派"}, {"key": "never", "title": "碰钱、账号、对外发消息", "text": "任务单碰到就不自动派（你点名的照常）", "tone": "bad"}, {"key": "named", "title": "你点名或「协同」手动选的", "text": "照常派，只放行点到的那几家，“别用 X”不算点名；「协同」关着的对话，没点名的都不派"}];

// 一个没见过的种类，在普通对话里加的（演示里没有那个对话）；`agents-adding` 时再加一个在它自己的对话里加的。
const adding: Obj[] = [
  { key: "server/demo-agent", kind: "demo-agent", shown: "Demo Agent", session: "adding-demo", started: iso(12), step: "install" },
  ...(params().get("scene") === "agents-adding" ? [{ key: "studio/grok", kind: "grok", shown: "Grok", session: "ag_studio_grok_demo", started: iso(3), step: params().get("step") ?? "login" }] : []),
];
const shownOf = (kind: string) => ({ codex: "ChatGPT", grok: "Grok", antigravity: "Antigravity" })[kind] ?? kind;
/** 能装在哪、还能加哪几家（同服务器 lib/cc_agents_adding.py）。 */
const addableOn = () => devices.map((d) => d.name as string).sort((a, b) => Number(b === "server") - Number(a === "server")).map((device) => ({
  device, online: device !== "desktop",
  kinds: (device === "server" ? ["grok", "antigravity", "codex"] : ["codex", "grok"]).filter((kind) => ![...agents, ...adding].some((a) => a.key === `${device}/${kind}`)).map((kind) => ({
    kind, shown: shownOf(kind), ready: device !== "server" || kind !== "codex",
    note: device === "server" ? (kind === "codex" ? "服务器上还装不了，可以装到电脑上" : "") : kind === "grok" ? "在电脑上只能讨论，不能做项目" : "",
  })),
}));

/** 演示里正在添加的走到哪一步；`null` 是加好了，登记进来。 */
export function demoAdding(key: string, step: string | null): void {
  const i = adding.findIndex((a) => a.key === key), [device, kind] = key.split("/");
  if (step) adding[i]!.step = step;
  else {
    adding.splice(i, 1);
    agents.push({ ...agents.find((a) => a.exec === kind)!, key, device, removable: device === "server", enabled: true, online: true, locked: [], pause: null, notes: "", stats: stats(0, 0, 0) });
  }
}

const listJson = (scene: string | null) =>
  JSON.stringify({
    version: 1,
    settings: scene === "agents-broken" ? { ...settings, broken: "registry.json 第 12 行不是合法的 JSON" } : settings,
    agents: sceneAgents(scene).map((a) => ({ ...a, ...pageOf(a, scene) })),
    devices: scene === "agents-empty" ? [] : devices,
    // 演示用：照服务器 lib/cc_names.py、lib/cc_policy.py 的输出抄的（叫法 12-17、规矩 12-18）；正式数据由服务器给
    names: DEMO_NAMES,
    rules: DEMO_RULES,
    ...(scene === "agents-old-add" ? {} : { addable_on: addableOn(), adding }),
  });

const changesJson = (scene: string | null) => {
  const pause = managedChange("c20261214-pause", 20, "agents.laptop/codex.pause", null, PAUSED, "dispatch", `暂停：${PAUSED.reason}`);
  const undone = { id: "c20261214-resume", at: iso(0), path: "agents.laptop/codex.pause", old: PAUSED, new: null, by: "ui", undo: "c20261214-pause", reason: "撤销托管的暂停，马上恢复" };
  const extra = scene === "agents-paused" || scene === "agents-todo" ? (resumed ? [undone, pause] : [pause]) : [];
  return { version: 1, changes: scene === "agents-empty" ? [] : [...extra, ...changes] };
};

/** 改一个路径；不合格返回原因（和 `cc-agents hub set` 的话一样）。手动改的执行器字段锁定。 */
function apply(path: string, value: unknown): string | null {
  if (path === "settings.auto") {
    if (typeof value !== "boolean") return "cc-agents: settings.auto 要是 true 或 false";
    settings.auto = value;
    return null;
  }
  const m = /^agents\.(.+)\.(enabled|model|effort)$/.exec(path);
  const agent = m && agents.find((a) => a.key === m[1]);
  if (!m || !agent) return `cc-agents: 不能改 ${path}`;
  if (typeof value !== (m[2] === "enabled" ? "boolean" : "string")) return `cc-agents: ${path} 的值不对`;
  changes.unshift({ id: `c-demo-${changes.length}`, at: iso(0), path, old: agent[m[2]], new: value, by: "ui" });
  agent[m[2]] = value;
  agent.locked = [...new Set([...(agent.locked as string[]), m[2]])];
  return null;
}

/** 撤销一条托管改动（同 `cc-agents undo`）：恢复旧值并锁定；暂停撤了就是恢复、不锁。 */
function undo(id: string): string | null {
  const c = changes.find((x) => x.id === id);
  if (!c) return `cc-agents: 没有编号 ${id} 的改动（cc-agents changes 看）`;
  if (c.by !== "managed") return "cc-agents: 只能撤销托管做的改动；自己改的直接改回去";
  const m = /^agents\.(.+)\.([a-z_]+)$/.exec(String(c.path));
  const agent = m && agents.find((a) => a.key === m[1]);
  if (!m || !agent) return `cc-agents: 这条改动撤不了：${String(c.path)}`;
  if (JSON.stringify(agent[m[2]]) !== JSON.stringify(c.new)) return `cc-agents: ${m[1]} 的 ${m[2]} 已经又改过，这条撤不了`;
  agent[m[2]] = c.old;
  if (m[2] !== "pause") agent.locked = [...new Set([...(agent.locked as string[]), m[2]])];
  changes.unshift({ id: `c-demo-${changes.length}`, at: iso(0), path: c.path, old: c.new, new: c.old, by: "ui", undo: id, reason: m[2] === "pause" ? "撤销托管的暂停，马上恢复" : "撤销托管改动，这一项锁定" });
  return null;
}

/** 交回托管（同 `cc-agents unlock`）。 */
function unlock(key: string, field: string): string | null {
  const agent = agents.find((a) => a.key === key);
  if (!agent) return `cc-agents: 没有这一项：${key}`;
  const old = agent.locked as string[];
  agent.locked = old.filter((f) => f !== field);
  changes.unshift({ id: `c-demo-${changes.length}`, at: iso(0), path: `agents.${key}.locked`, old, new: agent.locked, by: "ui", reason: `${field} 交回托管` });
  return null;
}

/** `?people=1|2|3`：这个对话里的参与者（3 个时 codex 在跑）。 */
function people(): Obj[] {
  const n = Number(params().get("people") ?? 0);
  const all = [
    { agent: "laptop/codex", exec: "codex", device: "laptop", status: n >= 3 ? "started" : "done", running: n >= 3, task: n >= 3 ? "查一下 CI 里为什么偶尔超时" : "登录失败的根因", task_type: "只读调查", talk: "", at: iso(n >= 3 ? 4 : 330), updated: iso(n >= 3 ? 1 : 329), count: 3 },
    { agent: "laptop/grok", exec: "grok", device: "laptop", status: "done", running: false, task: Q1.split("\n")[0], task_type: "讨论", talk: TALK, at: iso(25), updated: iso(23), count: 1 },
    { agent: "server/antigravity", exec: "antigravity", device: "server", status: "failed", running: false, task: `${Q1.split("\n")[0]}（第 2 轮）`, task_type: "讨论", talk: TALK, at: iso(15), updated: iso(13), count: 2 },
  ];
  return all.slice(0, Math.max(0, Math.min(3, n)));
}

/** `?collab=only|model|none`（`codex` 是旧参数，同 only）：每个对话一开始的样子。 */
function presetCollab(): Obj | null {
  const c = params().get("collab");
  if (c === "only" || c === "codex") return { mode: "only", agent: "codex" };
  if (c === "model") return { mode: "only", agent: "codex", model: "gpt-6-astra" };
  if (c === "none") return { mode: "none" };
  return null;
}

// ---- 待批准（群聊里的请示卡片，`?s=group`） ----

/** 群聊场景里 Claude 派给服务器上的 Antigravity 的那次（demo.ts 的输出里同一个编号）。 */
export const GROUP_RUN = "20261216-062005-7d1f0b";
const GROUP_LIVE_RUN = "20261216-064010-5e6f70";
const approvalRec = (id: string, ago: number, extra: Obj): Obj => ({
  id, created: iso(ago), expires: iso(ago - 10), status: "pending", agent: "server/antigravity", run: GROUP_RUN, session: "group",
  project: "laptop:D:\\work\\demo-api", where: "device", what: "", why: "", category: "", ...extra,
});
const approvals: Obj[] = [
  // 不是在 cchub 对话里派的（终端里的 cc 派的）：设备页“要你处理”里就地批准 / 拒绝（12-17）。
  approvalRec("a-20261216-064200-c0ffee", 0.5, {
    run: "20261216-064150-123abc", session: "", where: "box", what: "pip install requests",
    why: "装软件：任务单没说要装依赖",
  }),
  approvalRec("a-20261216-064130-0f1e2d", 1, {
    run: GROUP_LIVE_RUN, what: "npm publish --access public",
    why: "往外发东西：会把包发布到 npm 公开仓库，任务单里没说要发布，规则和模型都判不了",
  }),
  approvalRec("a-20261216-062130-aaaaaa", 24, {
    what: "git push origin fix-retry", why: "往外发东西（git push），任务单只说改代码",
    status: "denied", by: "ui", decided_at: iso(23),
  }),
  approvalRec("a-20261216-062200-bbbbbb", 23, {
    where: "box", what: "curl -sS https://registry.npmjs.org/undici | head -c 2000",
    why: "在服务器的沙箱里连外网查一个依赖的版本，规则判不了是不是往外发东西", status: "allowed", by: "bot", decided_at: iso(22),
  }),
];

/** 这个对话实际是什么（同服务器）：设过的照设的；没设过的跟“新对话默认”。 */
const collabOf = (session: string): Obj => (choices.has(session) ? choices.get(session) : presetCollab()) ?? (settings.auto ? { mode: "auto" } : { mode: "none" });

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
  const write = (run: () => string | null) => {
    // `?scene=agents-error`：不管改什么都失败，看就近的错误提示。
    const error = scene === "agents-error" ? "cc-agents: 登记表文件只读，不能保存" : run();
    if (error) reply(null, error);
    else queueMicrotask(() => emit({ type: "agents", op, json: listJson(scene), error: null }));
  };
  switch (op) {
    case "list":
      queueMicrotask(() => emit({ type: "agents", op, json: listJson(scene), error: null }));
      break;
    case "log":
      reply({ version: 1, records: scene === "agents-empty" ? [] : records, notices: [] });
      break;
    case "queue":
      reply({ version: 1, items: scene === "agents-empty" || scene === "agents-ok" ? [] : queue });
      break;
    case "changes":
      reply(changesJson(scene));
      break;
    case "set":
      write(() => apply(String(input.path), input.value));
      break;
    case "undo":
      write(() => {
        if ((scene === "agents-paused" || scene === "agents-todo") && input.id === "c20261214-pause") {
          resumed = true;
          return null;
        }
        return undo(String(input.id));
      });
      break;
    case "adding-session":
      write(() => {
        const { device, kind, session } = input as Record<string, string>;
        adding.push({ key: `${device}/${kind}`, kind, shown: shownOf(kind!), session, started: iso(0), step: "install" });
        return null;
      });
      break;
    case "unlock":
      write(() => unlock(String(input.agent), String(input.field)));
      break;
    case "participants": {
      const session = String(input.session);
      reply({ version: 1, session, collab: collabOf(session), participants: people() });
      break;
    }
    case "session-set": {
      const session = String(input.session);
      choices.set(session, (input.value as Obj | null) ?? null);
      reply({ version: 1, session, value: null, collab: collabOf(session) });
      break;
    }
    case "talk":
      if (input.id === TALK) reply(talk);
      else reply(null, `cc-agents: 没有讨论 ${String(input.id)}`);
      break;
    case "approvals":
      reply({ version: 1, approvals });
      break;
    case "decide": {
      const rec = approvals.find((a) => a.id === input.id);
      if (!rec) {
        reply(null, `cc-agents: 没有待批准 ${String(input.id)}（超过 7 天已清理，或编号写错了）`);
        break;
      }
      // `?decide=late`：你点之前已经在「派活」对话里批准了（先点的算数）。
      if (params().get("decide") === "late" && rec.status === "pending") Object.assign(rec, { status: "allowed", by: "bot", decided_at: iso(0) });
      const ok = rec.status === "pending";
      if (ok) Object.assign(rec, { status: input.decision === "allow" ? "allowed" : "denied", by: "ui", decided_at: iso(0) });
      reply({ ok, ...rec });
      break;
    }
    default:
      reply(null, `cc-agents: 不认识的操作 ${op}`);
  }
}
