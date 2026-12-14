// 开发时的假 bot（demo.ts 用）：几个中性的 bot 和它们的对话，点按钮、打字时像 bot 服务那样回显、改卡片状态、回话。
// `?view=bots` 打开 bot 视图（`&bot=@demo-lessons` 选别的，`&bot=` 不选）；`?scene=bots-down` bot 服务没在运行；
// `?scene=nobots` 服务器没配 bot（看不到 bot 图标）；`?botreply=none` 点了没有下文（看“已送达，等 bot 处理…”），
// `echo` 只回显（看“bot 正在想…”），`working` 追问只出进度，`fail` 回执报错（看“没送到”和重发）。
// 打字的说法：“撤回”、“第 N 条细说”、“第 N 条没用 / 有用”，别的回一句“收到”。截图用 `?botdraft=` / `?botsay=`（demo.ts）。
// 时间都按现在往前推，卡片的剩余时间、日期分隔线每次一样。
import sample from "../../testdata/bots/lines.jsonl?raw";
import type { BotInfo } from "./generated/BotInfo.ts";
import type { UiEvent } from "./generated/UiEvent.ts";

const params = new URLSearchParams(location.search);
const HOUR = 3600_000;
const now = Date.now();
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

type Line = Record<string, unknown> & { n?: number; at?: string };

/** 一个 bot 的对话：行按顺序给，`n`、`v`、`src` 自动补。 */
function chat(lines: (Line & { ago: number })[]): string[] {
  return lines.map(({ ago, ...line }, i) => JSON.stringify({ v: 1, n: i + 1, at: iso(now - ago * HOUR), src: `demo:${i + 1}`, ...line }));
}

const LINKS = [["运行记录", "https://bots.example.com/"]];
/** 同 bot 服务办成能撤回的事后回话里带的那句（bots.ts 的 `UNDO_HINT`）。 */
const UNDO = "说“撤回”可以撤掉。";
const ITEM_ACTIONS = [["useful", "有用"], ["useless", "没用"]];
const SETTINGS = { kind: "settings", muted: false, hint: "可以说：第 3 条没用、记住……、帮我查一下……", links: LINKS };
const digCard = (card: string, repo: string, why: string, expiresIn: number) => ({
  kind: "card",
  card,
  title: `深挖 ${repo}`,
  text: why,
  fields: [["种类", "例行任务"], ["例行任务", "dig"], ["标题", `深挖 ${repo}`], ["说明", why], ["输入", JSON.stringify({ url: `https://github.com/${repo}` })]],
  hash: card.repeat(11).slice(0, 64),
  expires: iso(now + expiresIn * HOUR),
  actions: [["approve", "批准"], ["deny", "拒绝"]],
});
const daily = (summary: string, items: object[], meta: string[]) => ({
  kind: "report",
  routine: "daily",
  run: "demo-run",
  title: "每日热门",
  result: { summary, meta, items },
  item_actions: ITEM_ACTIONS,
});
const repo = (title: string, score: number, text: string, extra: object = {}) => ({
  title,
  url: `https://github.com/${title}`,
  score,
  text,
  meta: ["TypeScript", `今天 +${score * 37} 星`],
  ...extra,
});

const TRENDING = chat([
  { ago: 30, ...SETTINGS },
  { ago: 26, ...daily("今天榜上 12 个仓库，值得动手试的是一个命令行录屏工具；其余多是合集或和你无关。", [
    repo("example/term-recorder", 8, "把终端会话录成可搜索的文本和动图，适合写文档时演示命令。", { highlight: true, tags: ["推荐"], note: "Record terminal sessions as searchable text.", memory: ["m1"] }),
    repo("example/sql-lint", 6, "SQL 风格检查，规则可配置；你现在的项目用不上，知道有就行。"),
    repo("example/icon-kit", 5, "一套开源图标，线条风格统一。"),
    repo("example/awesome-agents", 3, "智能体资源合集，链接多、质量参差。", { folded: true, note: "3 天内报过" }),
    repo("example/old-cli", 2, "老项目重新上榜。", { folded: true, note: "深挖过" }),
  ], ["榜上 12 个", "打分 sonnet", "0.04 美元"]) },
  { ago: 26, ...digCard("d1a2b3", "example/term-recorder", "分数 8，值得派人读一遍代码。", -2) },
  { ago: 25, kind: "card_state", card: "d1a2b3", state: "approved", text: "已批准，还没执行" },
  { ago: 25, kind: "card_state", card: "d1a2b3", state: "running", text: "执行中" },
  { ago: 24.6, kind: "card_state", card: "d1a2b3", state: "done", text: "已完成" },
  { ago: 24.6, kind: "report", routine: "dig", run: "demo-dig", title: "深挖 example/term-recorder", result: { summary: "值得用：录制格式是纯文本，能直接放进文档；依赖少，装起来快。", meta: ["派给 laptop/codex", "主控把关：批准 1 条"], items: [
    { title: "接入方式", text: "单个可执行文件，录制结果是 JSON 行，回放和搜索都在本地。" },
    { title: "要注意", text: "录制时会记下环境变量，分享前要先过滤。" },
  ] }, item_actions: ITEM_ACTIONS },
  { ago: 2.5, ...daily("今天智能体相关的项目多，最值得看的是一个给编码智能体做安全审计的技能；另一个模型路由器可以拿来对比现有网关。", [
    repo("example/security-audit-skill", 8, "多阶段安全审计，每条发现都经独立验证，输出机器可读的结果，适合放进提交前检查。", { highlight: true, tags: ["推荐"], meta: ["第 2 名", "JavaScript", "今天 +462 星"], memory: ["m1"] }),
    repo("example/model-router", 6, "按提示选模型的路由器，号称省一半成本，数字没验证；可以拿来和现在的网关对比。", { note: "Model router for agentic systems." }),
    repo("example/lazy-coder", 6, "给智能体加“少写代码”的约束，和你的取向一致。"),
    repo("example/skills-collection", 4, "中文技能合集，挑单项看。", { folded: true }),
    repo("example/k8s-dashboard", 2, "基础设施老项目。", { folded: true }),
    repo("example/crm-starter", 1, "和你无关。", { folded: true }),
  ], ["榜上 15 个", "3 天内报过的 4 个在折叠区"]) },
  { ago: 2.5, ...digCard("e4f5a6", "example/security-audit-skill", "分数 8；能直接放进提交前检查，值得先读一遍代码再决定。", 21.5) },
  { ago: 2.5, ...digCard("b7c8d9", "example/lazy-coder", "分数 6，看看它的约束怎么写的。", 21.5) },
  { ago: 2.4, kind: "card_state", card: "b7c8d9", state: "failed", text: "失败，可重新批准（dig：没有在线的智能体）", actions: [["approve", "重新批准"]] },
  { ago: 2.4, kind: "notice", level: "warn", title: "深挖没跑成", text: "没有在线的智能体：laptop 离线。设备上线后可以在卡片上重新批准。" },
]);

const LESSONS = chat([
  { ago: 170, ...SETTINGS },
  { ago: 51, kind: "report", routine: "weekly", run: "demo-weekly", title: "每周会话经验", result: {
    summary: "这周主要在改发票导入和 bot 的对话界面。最值得先处理的是两处：提交前没跑检查、挂载卡住时钩子不退出。",
    meta: ["读了 40 个会话", "笔记 96 条"],
    items: [
      { title: "提交前没跑检查", highlight: true, tags: ["坑", "建议记下"], text: "有 3 个会话提交后才发现检查没过，返工两次。", note: "建议记到 项目规则：提交前先跑一遍检查命令。", meta: ["出处 laptop/demo-api 12-04"] },
      { title: "挂载卡住时钩子不退出", tags: ["坑"], text: "写文件前的检查设了 60 秒超时，实际等了 150 秒。", meta: ["出处 服务器 12-05"] },
      { title: "先复现再写检查", tags: ["经验"], text: "写检查前先让问题出现一次，复现不了就不做。" },
    ],
    document: "# 每周会话经验\n\n这周主要在改**发票导入**和 bot 的对话界面。\n\n## 坑\n\n- **提交前没跑检查**：3 个会话提交后才发现检查没过。\n- **挂载卡住时钩子不退出**：超时设了 60 秒，实际等了 150 秒。\n\n## 经验\n\n1. 写检查前先复现一次。\n2. 改界面后看亮、暗、窄窗口三张截图。\n",
  }, item_actions: ITEM_ACTIONS },
  { ago: 51, kind: "card", card: "f0e1d2", title: "把“提交前先跑检查”写进项目规则", text: "这周有 3 个会话提交后才发现检查没过。", fields: [["种类", "手动建议"], ["标题", "把“提交前先跑检查”写进项目规则"], ["说明", "这周有 3 个会话提交后才发现检查没过。"], ["输入", "{}"]], hash: "f0e1d2".repeat(11).slice(0, 64), expires: iso(now + 117 * HOUR), actions: [["approve", "批准"], ["deny", "拒绝"]] },
  { ago: 30, kind: "user", id: "demo-u1", text: "第 2 条没用", seen: 3, via: { login: "user@example.com", node: "phone" } },
  { ago: 30, kind: "reply", for: "demo-u1", text: "记下了：第 2 条（挂载卡住时钩子不退出）没用。" },
  { ago: 29, kind: "user", id: "demo-u2", text: "帮我查一下检查命令能不能只跑前端", seen: 5, via: { login: "user@example.com", node: "laptop" } },
  { ago: 29, kind: "status", for: "demo-u2", state: "done", text: "查完了" },
  { ago: 29, kind: "reply", for: "demo-u2", text: "可以：`cc-check web webtest` 只跑类型检查和前端测试，约 20 秒。" },
]);

const RELEASES = chat([
  { ago: 100, ...SETTINGS, muted: true },
  ...["v2.1.344", "v2.1.345", "v2.1.346"].map((version, i) => ({
    ago: 70 - i * 30,
    kind: "report",
    routine: "watch",
    run: `demo-watch-${i}`,
    title: "新版本",
    result: { summary: `新版本 ${version}`, items: [{ title: version, url: `https://example.com/releases/${version}`, text: "修了几个和你的用法有关的问题；无界面模式下失败的一轮现在状态是 error。", meta: ["12-1" + i] }] },
    item_actions: ITEM_ACTIONS,
  })),
]);

const SYSTEM = chat([
  { ago: 49, kind: "notice", level: "alert", title: "新版本/watch 运行失败", text: "模型报错：账号暂时不可用。恢复后会自动重跑。", bot: "demo-releases", routine: "watch" },
  { ago: 2.4, kind: "notice", level: "alert", title: "每日热门/dig 运行失败", text: "dig：没有在线的智能体（laptop 离线）", bot: "demo-trending", routine: "dig" },
]);

/** testdata/bots/ 的样本（每种行都有），时间整体挪到最后一行是 10 分钟前。 */
function shifted(raw: string): string[] {
  const lines = raw.trim().split("\n").map((l) => JSON.parse(l) as Line);
  const last = Math.max(...lines.map((l) => Date.parse(String(l.at))));
  const offset = now - 10 * 60_000 - last;
  const move = (v: unknown) => (typeof v === "string" ? iso(Date.parse(v) + offset) : v);
  return lines.map((l) => JSON.stringify({ ...l, at: move(l.at), ...("expires" in l ? { expires: move(l.expires) } : {}) }));
}

const CHATS: Record<string, { title: string; lines: string[] }> = {
  "@demo-trending": { title: "每日热门", lines: TRENDING },
  "@demo-lessons": { title: "每周会话经验", lines: LESSONS },
  "@demo-releases": { title: "新版本", lines: RELEASES },
  "@demo-sample": { title: "样本（每种行）", lines: shifted(sample) },
  "@_system": { title: "系统", lines: SYSTEM },
};

/** 列表里的 bot；`?scene=nobots` 时没有（服务器没配）。 */
export function demoBots(scene: string | null): BotInfo[] | undefined {
  if (scene === "nobots") return undefined;
  return Object.entries(CHATS).map(([id, c]) => ({ id, title: c.title, updated: Math.floor(now / 1000), running: scene !== "bots-down" }));
}

/** 订阅一个 bot：回放它的对话。`?scene=syncing` 一直停在同步中（卡片锁住）。 */
export function demoBotAttach(key: string, scene: string | null, emit: (event: UiEvent) => void): void {
  const c = CHATS[key];
  if (!c) return;
  emit({ type: "attached", session: key, live: 1_000_000 });
  c.lines.forEach((payload, i) => emit({ type: "event", session: key, class: "durable", seq: i * 1000, payload }));
  if (scene !== "syncing") emit({ type: "synced", session: key });
  if (scene === "bots-down") emit({ type: "status", session: key, running: false });
}

/** 你点了按钮：回执，再像 bot 服务那样回显一句、办事（卡片状态、回话、settings）。用 queueMicrotask：无头截图的虚拟时钟跑在定时器前面。 */
export function demoBotInput(key: string, id: string, line: string, emit: (event: UiEvent) => void): void {
  const reply = params.get("botreply");
  if (reply === "fail") {
    queueMicrotask(() => emit({ type: "ack", session: key, id, error: "stalled" }));
    return;
  }
  queueMicrotask(() => emit({ type: "ack", session: key, id, error: null }));
  const c = CHATS[key];
  if (!c || reply === "none") return;
  const input = JSON.parse(line) as { kind: string; action?: string; card?: string; item?: { n: number; no: number }; muted?: boolean; seen?: number; text?: string };
  const parsed = c.lines.map((l) => JSON.parse(l) as Line);
  const write = (o: object) => {
    const payload = JSON.stringify({ v: 1, n: c.lines.length + 1, at: iso(Date.now()), src: `demo:${c.lines.length + 1}`, ...o });
    c.lines.push(payload);
    queueMicrotask(() => emit({ type: "event", session: key, class: "durable", seq: c.lines.length * 1000, payload }));
  };
  const echo = (text: string) => write({ kind: "user", id, text, seen: input.seen ?? 0, via: { login: "user@example.com", node: "laptop" } });
  /** 最新一份日报第 `no` 条的标题（“第 N 条”落到的那份）。 */
  const itemTitle = (no: number) => {
    const report = [...parsed].reverse().find((l) => l.kind === "report") as { result?: { items?: { title?: string }[] } } | undefined;
    return report?.result?.items?.[no - 1]?.title ?? "";
  };
  if (input.kind === "text") {
    const text = String(input.text ?? "");
    echo(text);
    if (reply === "echo") return;
    const followup = /^第\s*(\d+)\s*条细说/.exec(text);
    const feedback = /^第\s*(\d+)\s*条(没用|有用)/.exec(text);
    if (text === "撤回") {
      write({ kind: "reply", for: id, text: "撤回了：第 2 条（example/model-router）没用。" });
    } else if (followup) {
      const title = itemTitle(Number(followup[1]));
      write({ kind: "status", for: id, state: "working", text: `正在看第 ${followup[1]} 条（${title}）…` });
      if (reply === "working") return;
      write({ kind: "reply", for: id, text: `**${title}**：README 里写的是……（演示：真的 bot 会读仓库说明、结合你的偏好答，约 15 秒）` });
      write({ kind: "status", for: id, state: "done", text: "看完了 · 0.08 美元" });
    } else if (feedback) {
      write({ kind: "reply", for: id, text: `记下了：第 ${feedback[1]} 条（${itemTitle(Number(feedback[1]))}）${feedback[2]}。${UNDO}` });
    } else {
      write({ kind: "reply", for: id, text: "收到。（演示：真的 bot 按说法表办，认不出的交给模型理解；说“帮助”看能说什么）" });
    }
  } else if (input.kind === "settings") {
    echo(input.muted ? "静音" : "打开通知");
    write({ ...SETTINGS, muted: !!input.muted });
  } else if (input.card) {
    const card = [...parsed].reverse().find((l) => l.kind === "card" && l.card === input.card);
    const title = String(card?.title ?? input.card);
    if (input.action === "approve") {
      echo(`批准「${title}」`);
      write({ kind: "card_state", card: input.card, state: "approved", text: "已批准，还没执行" });
      write({ kind: "card_state", card: input.card, state: "running", text: "执行中" });
    } else {
      echo(`拒绝「${title}」`);
      write({ kind: "card_state", card: input.card, state: "denied", text: "已拒绝" });
    }
  } else if (input.item) {
    const report = parsed.find((l) => l.n === input.item!.n) as { result?: { items?: { title?: string }[] } } | undefined;
    const title = report?.result?.items?.[input.item.no - 1]?.title ?? "";
    const verdict = input.action === "useful" ? "有用" : "没用";
    echo(`第 ${input.item.no} 条（${title}）${verdict}`);
    write({ kind: "reply", for: id, text: `记下了：第 ${input.item.no} 条（${title}）${verdict}。${UNDO}` });
  }
}
