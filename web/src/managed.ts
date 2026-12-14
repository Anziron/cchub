/**
 * 设备页里“托管”的显示规则（纯逻辑，测试 web/test/managed.test.ts）：额度条、“自动派时会怎样”、暂停、账号、
 * 托管 / 手动标记、托管记录的文字、筛选和能不能撤销。
 *
 * 规矩在服务器上（agent-config 的 `cc_agents_managed.py`：`quota_verdict`、暂停的种类；`cc-agents` 的 `gate`、`undo`），
 * 这里照着写成给人看的话；真正放不放行、撤不撤得了仍由服务器定，写不准只会说错，不会多派。
 */
import { agoText, defaultChoice, whenText, type AgentInfo, type Change, type Observed, type Pause, type Talk, type TalkRound, type Tone } from "./agents.ts";

/** 自动派最多用到任一额度窗口的这么多（用户 12-12 定）；额度超过这么久没更新就当读不到。 */
export const QUOTA_LIMIT = 80;
export const QUOTA_FRESH_MS = 2 * 3600_000;

const time = (iso: string | null | undefined): number => (iso ? new Date(iso).getTime() : NaN);

export interface QuotaBar {
  name: string;
  used: number;
  tone: Tone;
  /** “今天 19:30 恢复”“已过恢复时间”，没有恢复时间是空串。 */
  reset: string;
  /** 过了恢复时间：自动派当它清零了。 */
  expired: boolean;
}

export interface QuotaView {
  bars: QuotaBar[];
  /** 读不到、太旧、不能用时的说明；正常是空串。 */
  note: string;
  tone: Tone;
  /** “10 分钟前读的”。 */
  checked: string;
}

const barTone = (used: number): Tone => (used >= 100 ? "bad" : used >= QUOTA_LIMIT ? "wait" : "ok");

/** 额度条：每个窗口一条（80% 起黄、用满红），太旧的整块灰掉；读不到的写原因。 */
export function quotaView(a: Pick<AgentInfo, "billing" | "observed">, now: number = Date.now()): QuotaView {
  const seen = a.observed;
  const none = (note: string, tone: Tone = "muted"): QuotaView => ({ bars: [], note, tone, checked: "" });
  if (!seen) return none("还没探测过");
  if (a.billing === "metered") return none("按量计费（API key），没有额度窗口");
  const q = seen.quota;
  if (!q) return none(seen.quota_error ? `读不到额度：${seen.quota_error}` : "读不到额度");
  const stale = !(now - time(q.checked_at) <= QUOTA_FRESH_MS);
  const bars = q.windows.map((w) => {
    const expired = w.resets_at !== null && time(w.resets_at) <= now;
    return {
      name: w.name,
      used: w.used,
      tone: stale || expired ? "muted" : barTone(w.used),
      reset: expired ? "已过恢复时间" : w.resets_at ? `${whenText(w.resets_at, now)} 恢复` : "",
      expired,
    } satisfies QuotaBar;
  });
  const checked = q.checked_at ? `${agoText(q.checked_at, now)}读的` : "";
  if (stale) return { bars, note: `额度是 ${agoText(q.checked_at, now) || "很久以前"}读的，太旧了：自动派按每天上限`, tone: "muted", checked };
  if (q.allowed === false) return { bars, note: "后台说这个账号的额度现在不能用了", tone: "bad", checked };
  if (!bars.length) return { bars, note: "没读到额度窗口", tone: "muted", checked };
  return { bars, note: "", tone: "ok", checked };
}

/** 服务器 `quota_verdict` 的同一套：过了恢复时间的窗口不算；太旧、没有窗口是读不到。 */
function quotaVerdict(seen: Observed | null, now: number): { kind: "ok"; max: number } | { kind: "over"; text: string; used: number } | { kind: "unknown" } {
  const q = seen?.quota;
  if (!q || !q.checked_at || !(now - time(q.checked_at) <= QUOTA_FRESH_MS)) return { kind: "unknown" };
  // 恢复时间读不懂的照算（和额度条一样不当它过了恢复时间）。
  const live = q.windows.filter((w) => w.resets_at === null || !(time(w.resets_at) <= now));
  if (q.allowed === false) return { kind: "over", text: "额度现在不能用：没点名的出审批卡片", used: Math.max(0, ...live.map((w) => w.used)) };
  const over = live.filter((w) => w.used >= QUOTA_LIMIT);
  if (over.length) {
    const w = over.reduce((a, b) => (b.used > a.used ? b : a));
    const back = w.resets_at ? `，${whenText(w.resets_at, now)} 恢复` : "";
    return { kind: "over", text: `「${w.name}」用了 ${Math.round(w.used)}%：没点名的出审批卡片${back}`, used: w.used };
  }
  if (!q.windows.length) return { kind: "unknown" };
  return { kind: "ok", max: Math.max(0, ...live.map((w) => w.used)) };
}

/** 新鲜额度里用得最多的那个窗口（%）：按量计费、读不到、太旧都是 null；过了恢复时间的窗口不算。 */
export function quotaMax(a: Pick<AgentInfo, "billing" | "observed">, now: number = Date.now()): number | null {
  if (a.billing === "metered") return null;
  const v = quotaVerdict(a.observed, now);
  if (v.kind === "ok") return v.max;
  if (v.kind === "over") return v.used;
  return null;
}

/** 自动指派开着时，这个执行器没点名的活会怎样（照服务器把关的顺序）。 */
export function autoVerdict(a: AgentInfo, now: number = Date.now()): { text: string; tone: Tone } {
  if (!a.enabled) return { text: "已停用：不派", tone: "muted" };
  if (a.pause) return { text: "暂停中：不派", tone: "wait" };
  if (a.login === "未登录" || a.login === "未安装") return { text: `${a.login}：不派`, tone: "bad" };
  if (a.billing === "metered") return { text: "按量计费：没点名的出审批卡片", tone: "wait" };
  const v = quotaVerdict(a.observed, now);
  if (v.kind === "over") return { text: v.text, tone: "wait" };
  if (v.kind === "ok") return { text: `按额度自动派（最多用到 ${QUOTA_LIMIT}%，现在最高 ${Math.round(v.max)}%）`, tone: "ok" };
  return { text: "读不到额度：算进每天上限", tone: "muted" };
}

const PAUSES: Record<string, { title: string; back?: string }> = {
  failures: { title: "连续失败，暂停中" },
  login: { title: "登录失效", back: "重新登录后自动恢复" },
  missing: { title: "设备上找不到它", back: "装回来后自动恢复" },
  exec: { title: "中枢暂停了这一种", back: "" },
  upgrade: { title: "正在升级" },
};

/** 暂停横幅：标题、什么时候恢复；只有连续失败的能马上恢复（别的撤了下一趟探测还会再停）。 */
export function pauseView(pause: Pause | null): { title: string; back: string; canResume: boolean } | null {
  if (!pause) return null;
  const known = PAUSES[pause.kind];
  const until = pause.until ? whenText(pause.until) : "";
  let back = known?.back ?? (until ? `${until} 自动恢复` : "");
  if (pause.kind === "upgrade") back = until ? `升级完自动恢复（最迟${until}）` : "升级完自动恢复";
  return { title: known?.title ?? "暂停中", back, canResume: pause.kind === "failures" };
}

/** “马上恢复”要撤销的那条：设下这次暂停的托管改动（种类、时间对得上）。 */
export function pauseChange(changes: Change[], a: Pick<AgentInfo, "key" | "pause">): string | null {
  const pause = a.pause;
  if (!pause) return null;
  const hit = changes.find((c) => {
    const n = c.new as Partial<Pause> | null;
    return c.id && c.by === "managed" && c.path === `agents.${a.key}.pause` && n && typeof n === "object" && n.kind === pause.kind && n.at === pause.at;
  });
  return hit?.id ?? null;
}

/** 账号：账号登录写套餐；API key 写按量计费和中转；没登录、没装标红；没探测过用登记表的登录状态。 */
export function accountText(a: Pick<AgentInfo, "billing" | "observed" | "login">): { text: string; tone: Tone } {
  const seen = a.observed;
  if (!seen) return { text: a.login, tone: "muted" };
  if (!seen.installed) return { text: "没装", tone: "bad" };
  if (seen.login === "none") return { text: "未登录", tone: "bad" };
  if (a.billing === "metered") return { text: `API key · 按量计费${seen.provider ? ` · 中转 ${seen.provider}` : ""}`, tone: "wait" };
  const plan = seen.plan || seen.quota?.plan || "";
  if (a.billing === "subscription") return { text: `账号登录${plan ? ` · ${plan}` : ""}`, tone: "ok" };
  return { text: a.login, tone: "muted" };
}

/** 上次探测：多久以前，或失败原因（设备卡片、执行器详情）。 */
export function probeText(p: { probed_at: string; error: string }, now: number = Date.now()): { text: string; tone: Tone } {
  if (p.error) return { text: `上次探测失败：${p.error}`, tone: "bad" };
  if (p.probed_at) return { text: `${agoText(p.probed_at, now)}探测`, tone: "muted" };
  return { text: "还没探测过", tone: "muted" };
}

export type ManagedField = "model" | "models" | "version";

const MANAGED_HINT: Record<ManagedField, [string, string]> = {
  model: ["跟官方推荐的默认模型，接中转的只换成中转有的", "托管不再动它；交回托管后按官方推荐的默认"],
  models: ["按官方模型清单同步，6 小时一次", "托管不再同步；交回托管后按官方清单"],
  version: ["新版本发布满 1 天、设备上没在用时自动升级", "托管不再升级；交回托管后接着自动升"],
};

/** 托管管的三项（默认模型、可用模型、版本）是托管着还是手动改过（锁定，能交回托管）；版本只管 npm 装的 codex。 */
export function managedMark(a: Pick<AgentInfo, "locked" | "exec" | "observed" | "version">, field: ManagedField): { managed: boolean; label: string; hint: string; unlock: boolean } | null {
  const locked = a.locked.includes(field);
  if (field === "version" && !locked && !(a.exec === "codex" && a.observed?.install === "npm")) return null;
  const [managedHint, lockedHint] = MANAGED_HINT[field];
  if (!locked) return { managed: true, label: "托管", hint: managedHint, unlock: false };
  return { managed: false, label: field === "version" ? `固定在 ${a.version || "现在的版本"}` : "手动改过", hint: lockedHint, unlock: true };
}

// ---- 托管记录 ----

const FIELDS: Record<string, string> = {
  enabled: "启用", model: "默认模型", effort: "默认强度", notes: "说明", models: "可用模型", version: "版本", pause: "暂停", locked: "锁定", scratch: "临时目录",
};
const SETTINGS: Record<string, string> = { auto: "自动指派", daily_cap: "每天上限", tz: "时区", gate_model: "逐条审命令的模型" };
const BY: Record<string, string> = { managed: "托管", ui: "你（cchub）", cli: "命令行", device: "设备上换的" };

export const byText = (by: string): string => BY[by] ?? (by || "不知道");

const AGENT_FIELD = /^agents\.([^.]+)\.([a-z_]+)$/;

const short = (s: string, n = 20): string => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
const ids = (x: unknown): string[] => (Array.isArray(x) ? x.map((m) => (m && typeof m === "object" ? String((m as { id?: unknown }).id ?? "") : String(m))) : []);
const names = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);

function plain(v: unknown): string {
  if (v === null || v === undefined) return "（空）";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "开" : "关";
  return JSON.stringify(v);
}

function fieldValue(field: string, v: unknown): string {
  if (field === "enabled") return v ? "启用" : "停用";
  if (field === "model" || field === "effort") return defaultChoice(typeof v === "string" ? v : "");
  if (field === "notes") return typeof v === "string" && v ? `「${short(v)}」` : "（空）";
  return plain(v);
}

/** 一项的改动写成一句话：模型清单写增减，锁定写交回托管 / 锁定，暂停写暂停 / 恢复，其余“旧 → 新”。 */
function fieldText(field: string, old: unknown, value: unknown): string {
  if (field === "models") {
    const before = ids(old);
    const after = ids(value);
    const added = after.filter((m) => !before.includes(m));
    const removed = before.filter((m) => !after.includes(m));
    const parts = [added.length ? `新增 ${added.join("、")}` : "", removed.length ? `去掉 ${removed.join("、")}` : ""].filter(Boolean);
    return parts.length ? parts.join("；") : "模型说明有更新";
  }
  if (field === "pause") return value ? "暂停" : "恢复";
  if (field === "locked") {
    const before = names(old);
    const after = names(value);
    const label = (fs: string[]) => fs.map((f) => FIELDS[f] ?? f).join("、");
    const locked = after.filter((f) => !before.includes(f));
    const freed = before.filter((f) => !after.includes(f));
    return [locked.length ? `锁定：${label(locked)}` : "", freed.length ? `交回托管：${label(freed)}` : ""].filter(Boolean).join("；") || "锁定没变";
  }
  return `${fieldValue(field, old)} → ${fieldValue(field, value)}`;
}

export interface ChangeView {
  /** 哪个执行器（`<设备>/<种类>`）；设置、整份登记表的改动是空串。 */
  agent: string;
  what: string;
  text: string;
  by: string;
}

export function changeView(c: Change): ChangeView {
  const by = byText(c.by);
  const m = AGENT_FIELD.exec(c.path);
  if (m) return { agent: m[1]!, what: FIELDS[m[2]!] ?? m[2]!, text: fieldText(m[2]!, c.old, c.new), by };
  const whole = /^agents\.([^.]+)$/.exec(c.path);
  if (whole) return { agent: whole[1]!, what: "登记", text: c.new === "added" ? "登记了" : plain(c.new), by };
  if (c.path === "agents") {
    const synced = c.new && typeof c.new === "object" ? names((c.new as { synced?: unknown }).synced) : [];
    return { agent: "", what: "登记表", text: synced.length ? `同步：${synced.join("、")}` : plain(c.new), by };
  }
  const setting = /^settings\.(.+)$/.exec(c.path);
  if (setting) return { agent: "", what: SETTINGS[setting[1]!] ?? setting[1]!, text: `${plain(c.old)} → ${plain(c.new)}`, by };
  return { agent: "", what: c.path, text: plain(c.new), by };
}

/**
 * 这条能不能撤销（和 `cc-agents undo` 同一套）：只有托管做的、有编号、改的是执行器的一项；撤过的是 `undone`；
 * 那一项现在不是这条改成的样子（之后又改过、暂停已经恢复、执行器没了）是 `changed`；不能撤的是 null（含探测定的暂停）。
 * 模型清单按型号比：界面上的模型没有官方清单的全部字段。
 */
export function undoState(c: Change, changes: Change[], agents: AgentInfo[] | null): "ok" | "undone" | "changed" | null {
  const m = AGENT_FIELD.exec(c.path);
  // 登记表还没读到（`agents` 是 null）：先不说能不能撤。
  if (!c.id || c.by !== "managed" || !m || !agents) return null;
  // 探测定的暂停（登录失效、找不到、中枢暂停）撤了，下一趟探测还会再停：只有连续失败的能撤（同 pauseView 的“马上恢复”）。
  if (m[2] === "pause" && c.new && (c.new as Partial<Pause>).kind !== "failures") return null;
  if (changes.some((x) => x.undo === c.id)) return "undone";
  // 同一项后来又改过（`changes` 新的在前），哪怕又改回同一个值，也只有最新那条能撤。
  const at = changes.indexOf(c);
  if (at > 0 && changes.slice(0, at).some((x) => x.path === c.path)) return "changed";
  const a = agents.find((x) => x.key === m[1]);
  if (!a) return "changed";
  const field = m[2]!;
  let same: boolean;
  if (field === "models") same = ids(a.models).join("\n") === ids(c.new).join("\n");
  else if (field === "pause") {
    const n = c.new as Partial<Pause> | null;
    same = a.pause ? !!n && n.kind === a.pause.kind && n.at === a.pause.at : n === null;
  } else same = JSON.stringify((a as unknown as Record<string, unknown>)[field] ?? null) === JSON.stringify(c.new ?? null);
  return same ? "ok" : "changed";
}

export type ChangeFilter = "all" | "managed" | "manual";

export function filterChanges(changes: Change[], filter: ChangeFilter): Change[] {
  if (filter === "all") return changes;
  return changes.filter((c) => (c.by === "managed") === (filter === "managed"));
}

/** 筛选按钮：“全部”总在，托管、手动只列有记录的，带个数。 */
export function changeFilters(changes: Change[]): { key: ChangeFilter; label: string; count: number }[] {
  const all: [ChangeFilter, string][] = [["all", "全部"], ["managed", "托管"], ["manual", "手动"]];
  return all.map(([key, label]) => ({ key, label, count: filterChanges(changes, key).length })).filter((f) => f.key === "all" || f.count > 0);
}

/** 某个执行器最近的改动（含登记），保持新的在前。 */
export function recentChanges(changes: Change[], key: string, limit = 5): Change[] {
  return changes.filter((c) => c.path === `agents.${key}` || c.path.startsWith(`agents.${key}.`)).slice(0, limit);
}

// ---- 讨论原话 ----

/** 一条讨论记录在哪一轮：先按回答里的派活编号找，没答完的按编号 `<讨论编号>-<轮>-<序号>` 认。 */
export function talkRound(talk: Talk, recordId: string): TalkRound | null {
  const hit = talk.rounds.find((r) => r.answers.some((a) => a.record === recordId));
  if (hit) return hit;
  const m = /-(\d+)-\d+$/.exec(recordId.startsWith(`${talk.id}-`) ? recordId.slice(talk.id.length) : "");
  return m ? talk.rounds.find((r) => r.round === Number(m[1])) ?? null : null;
}
