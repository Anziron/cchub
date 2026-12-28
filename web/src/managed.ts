/**
 * 设备页里“托管”的显示规则（纯逻辑，测试 web/test/managed.test.ts）：额度条、暂停、
 * 托管 / 手动标记、托管记录（托管、你、Claude 照你说的改了什么）的文字、筛选和能不能撤销。
 *
 * 规矩在服务器上（agent-config 的 `cc_agents_managed.py`：`quota_verdict`、暂停的种类；`cc-agents` 的 `gate`、`undo`），
 * 这里照着写成给人看的话；真正放不放行、撤不撤得了仍由服务器定，写不准只会说错，不会多派。
 */
import { agentBrand, agentText, agoText, companyText, defaultChoice, isTime, tierName, whenText, zh, type AgentInfo, type Change, type Pause, type Talk, type TalkRound, type Tone } from "./agents.ts";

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
      reset: expired ? "已过恢复时间" : isTime(w.resets_at) ? `${whenText(w.resets_at, now)} 恢复` : "",
      expired,
    } satisfies QuotaBar;
  });
  const checked = q.checked_at ? `${agoText(q.checked_at, now)}读的` : "";
  if (stale) return { bars, note: `额度是 ${agoText(q.checked_at, now) || "很久以前"}读的，太旧了：自动派按每天上限`, tone: "muted", checked };
  if (q.allowed === false) return { bars, note: "后台说这个账号的额度现在不能用了", tone: "bad", checked };
  if (!bars.length) return { bars, note: "没读到额度窗口", tone: "muted", checked };
  return { bars, note: "", tone: "ok", checked };
}

const PAUSES: Record<string, { title: string; back?: string }> = {
  failures: { title: "连续失败，暂停中" },
  login: { title: "登录失效", back: "重新登录后自动恢复" },
  missing: { title: "设备上找不到它", back: "装回来后自动恢复" },
  upgrade: { title: "正在升级" },
};

/** 暂停横幅：标题、什么时候恢复；只有连续失败的能马上恢复（别的撤了下一趟探测还会再停）。 */
export function pauseView(pause: Pause | null, now: number = Date.now()): { title: string; back: string; canResume: boolean } | null {
  if (!pause) return null;
  const known = PAUSES[pause.kind];
  const until = isTime(pause.until) ? whenText(pause.until, now) : "";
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

/** 上次检查（托管探测；“模型和额度”的“版本”里跟在“上次检查”后面）：多久以前，或失败原因。 */
export function probeText(p: { probed_at: string; error: string }, now: number = Date.now()): { text: string; tone: Tone } {
  if (p.error) return { text: `失败：${p.error}`, tone: "bad" };
  if (p.probed_at) return { text: agoText(p.probed_at, now), tone: "muted" };
  return { text: "还没检查过", tone: "muted" };
}

export type ManagedField = "models" | "version";

const MANAGED_HINT: Record<ManagedField, [string, string]> = {
  models: ["按官方模型清单同步，6 小时一次", "托管不再同步；交回托管后按官方清单"],
  version: ["新版本发布满 1 天、设备上没在用时自动升级", "托管不再升级；交回托管后接着自动升"],
};

/** 托管自动升级的只有 npm 装的 ChatGPT。 */
export const autoUpgrades = (a: Pick<AgentInfo, "exec" | "observed">): boolean => agentBrand(a.exec) === "chatgpt" && a.observed?.install === "npm";

/** 可用模型、版本是托管着还是手动改过（锁定，能交回托管）；版本只管自动升级的。 */
export function managedMark(a: Pick<AgentInfo, "locked" | "exec" | "observed" | "version">, field: ManagedField): { managed: boolean; label: string; hint: string; unlock: boolean } | null {
  const locked = a.locked.includes(field);
  if (field === "version" && !locked && !autoUpgrades(a)) return null;
  const [managedHint, lockedHint] = MANAGED_HINT[field];
  if (!locked) return { managed: true, label: "托管", hint: managedHint, unlock: false };
  return { managed: false, label: field === "version" ? `固定在 ${a.version || "现在的版本"}` : "手动改过", hint: lockedHint, unlock: true };
}

// ---- 托管记录 ----

const FIELDS: Record<string, string> = {
  enabled: "启用", model: "默认模型", effort: "思考深度", notes: "备注", models: "可用模型", version: "版本", pause: "暂停", locked: "锁定", scratch: "临时目录",
  tier: "权限", company: "公司项目",
};
const SETTINGS: Record<string, string> = { auto: "新对话默认开「协同」", daily_cap: "每天上限", tz: "时区", gate_model: "逐条审命令的模型" };
const BY: Record<string, string> = { managed: "托管", ui: "你（cchub）", cli: "命令行", device: "设备上换的", setup: "安装时写的", claude: "Claude（照你在对话里说的）" };
/** 一句话里的“谁”。 */
const SUBJECT: Record<string, string> = { managed: "托管", ui: "你", cli: "命令行", device: "设备上", setup: "安装时", claude: "Claude" };

/** 谁改的：对话里改的（带会话编号）是 Claude 照你说的改的。 */
export const changedBy = (c: Pick<Change, "by" | "session">): string => (c.session ? "claude" : c.by);
export const byText = (c: Pick<Change, "by" | "session">): string => BY[changedBy(c)] ?? (c.by || "不知道");
/** 改的是哪个智能体，不是就是空串。 */
export const changeAgent = (c: Pick<Change, "path">): string => /^agents\.([^.]+)/.exec(c.path)?.[1] ?? "";

const AGENT_FIELD = /^agents\.([^.]+)\.([a-z_]+)$/;

const short = (s: string, n = 20): string => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
const ids = (x: unknown): string[] => (Array.isArray(x) ? x.map((m) => (m && typeof m === "object" ? String((m as { id?: unknown }).id ?? "") : String(m))) : []);
const names = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

function plain(v: unknown): string {
  if (v === null || v === undefined) return "（空）";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "开" : "关";
  return JSON.stringify(v);
}

/** 模型清单的增减：“新增 c、d，去掉 a”；型号没变是说明有更新。 */
function modelsDiff(old: unknown, value: unknown): string {
  const before = ids(old);
  const after = ids(value);
  const added = after.filter((m) => !before.includes(m));
  const removed = before.filter((m) => !after.includes(m));
  const parts = [added.length ? `新增 ${added.join("、")}` : "", removed.length ? `去掉 ${removed.join("、")}` : ""].filter(Boolean);
  return parts.length ? parts.join("，") : "说明有更新";
}

/** 智能体某一项的改动写成一句：`it` 是“laptop 的 ChatGPT”或“它”，`its` 是“laptop 的 ChatGPT 的”或空。 */
function fieldSentence(who: string, c: Change, field: string, it: string, its: string): string {
  const label = FIELDS[field] ?? field;
  switch (field) {
    case "model":
      return zh(who, "把", its, "默认模型换成", defaultChoice(text(c.new)));
    case "effort":
      return zh(who, "把", its, "思考深度换成", text(c.new) || "默认");
    case "enabled":
      return zh(who, c.new ? "启用了" : "停用了", it);
    case "notes":
      return zh(who, "改了", its, "备注");
    case "models":
      return zh(who, "同步了", its, "可用模型：", modelsDiff(c.old, c.new));
    case "version":
      if (c.undo) return zh(who, "把", it, "装回", text(c.new), "（撤销升级）");
      if (c.by === "managed") return zh(who, "把", it, "升到", text(c.new));
      return zh(who, "把", its, "版本换成", text(c.new));
    case "pause":
      if (c.new) return zh(who, "暂停了", it);
      return c.undo ? zh(who, "撤销了暂停，", it, "马上恢复") : zh(who, "恢复了", it);
    case "locked": {
      const before = names(c.old);
      const after = names(c.new);
      const fields = (fs: string[]) => fs.map((f) => FIELDS[f] ?? f).join("、");
      const locked = after.filter((f) => !before.includes(f));
      const freed = before.filter((f) => !after.includes(f));
      if (locked.length && freed.length) return zh(who, "锁定了", its, fields(locked), "，", "把", fields(freed), "交回托管");
      if (locked.length) return zh(who, "锁定了", its, fields(locked));
      if (freed[0] === "model" || freed[0] === "effort") return zh(who, "把", its, fields(freed), "交给 Claude 自己选");
      if (freed.length) return zh(who, "把", its, fields(freed), "交回托管");
      return zh(who, "改了", its, "锁定");
    }
    case "scratch":
      return zh(who, "把", its, "临时目录换成", text(c.new) || "（空）");
    case "tier":
      return zh(who, "把", its, "权限改成", tierName(text(c.new)));
    case "company":
      return c.new ? zh(who, "给", it, "放行了公司项目") : zh(who, "不再给", it, "放行公司项目");
    case "memory":
      if (Array.isArray(c.new)) return zh(who, "整理了", its, "记忆");
      return zh(who, "让", it, c.new ? "记住：" : "忘掉：", text(c.new || c.old));
    case "about":
      return zh(who, "把", its, c.new ? `介绍改成：擅长${text(c.new)}` : "介绍换回默认的");
    case "problem":
      return zh(who, it, c.new ? `自检没过：${text(c.new)}` : "自检过了");
    default:
      return zh(who, "改了", its, label);
  }
}

/**
 * 托管记录的一行一句（用户 12-15 定：一行只放谁做的、一句话、时间，细节点开看）：谁把哪个智能体的哪一项改成了什么。
 * `showAgent` 为假时（智能体自己的改动记录里）不写是谁的。为什么、来源点开看（`byText`、`c.reason`、`c.source`）。
 */
export function changeSentence(c: Change, showAgent = true): string {
  const who = SUBJECT[changedBy(c)] ?? "不知道谁";
  const m = AGENT_FIELD.exec(c.path);
  if (m) {
    const sentence = fieldSentence(who, c, m[2]!, showAgent ? agentText(m[1]!) : "它", showAgent ? zh(agentText(m[1]!), "的") : "");
    if (c.revert) return `${sentence}（改回上一次的）`;
    // 撤销托管改动留下的那条：版本、暂停的说法里已经带着“撤销”。
    return c.undo && m[2] !== "version" && m[2] !== "pause" ? `${sentence}（撤销托管的改动）` : sentence;
  }
  const whole = /^agents\.([^.]+)$/.exec(c.path);
  if (whole && c.new === "added") return zh(who, "登记了", agentText(whole[1]!));
  if (whole && c.new === "removed") return zh(who, "从登记表删掉了", agentText(whole[1]!));   // cc-agents remove（12-15 删 cursor 时加的）
  if (whole) return zh(who, "改了", agentText(whole[1]!), "的登记");
  if (c.path === "agents") {
    const synced = c.new && typeof c.new === "object" ? names((c.new as { synced?: unknown }).synced) : [];
    return zh(who, "同步了登记表", synced.length ? `：${synced.join("、")}` : "");
  }
  const setting = /^settings\.(.+)$/.exec(c.path);
  if (setting?.[1] === "auto") return zh(who, "把新对话的「协同」默认改成", c.new ? "开" : "关");
  if (setting) return zh(who, "把", SETTINGS[setting[1]!] ?? setting[1]!, "从", plain(c.old), "改成", plain(c.new));
  return zh(who, "改了", c.path);
}

/** 撤销确认框里一项的值：和第一层、第二层一样的写法。 */
function previewValue(field: string, v: unknown): string {
  switch (field) {
    case "model":
      return defaultChoice(text(v));
    case "effort":
      return text(v) || "默认";
    case "enabled":
      return v ? "启用" : "停用";
    case "notes":
      return text(v) ? `「${short(text(v))}」` : "（空）";
    case "models":
      return ids(v).join("、") || "（空）";
    case "pause":
      return v && typeof v === "object" ? `暂停中：${text((v as Partial<Pause>).reason)}` : "不暂停";
    case "tier":
      return tierName(text(v));
    case "company":
      return companyText(v === true);
    default:
      return plain(v);
  }
}

/** 撤销确认框（用户 12-15 定：撤销收进 ⋮，先确认“当前 → 回到”）：撤的是哪一项、当前、撤了回到什么、撤了以后会怎样。 */
export function undoPreview(c: Change): { what: string; now: string; back: string; note: string } {
  const m = AGENT_FIELD.exec(c.path);
  const field = m?.[2] ?? "";
  const back = previewValue(field, c.old);
  let note = "撤销后这一项改成手动，托管不再动它；以后能交回托管。";
  if (field === "pause") note = "马上恢复派活。";
  else if (field === "version") note = `设备空闲时装回 ${back}，之后固定在这个版本；以后能交回托管。`;
  return { what: m ? `${agentText(m[1]!)} · ${FIELDS[field] ?? field}` : c.path, now: previewValue(field, c.new), back, note };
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
  // 探测定的暂停（登录失效、找不到）撤了，下一趟探测还会再停：只有连续失败的能撤（同 pauseView 的“马上恢复”）。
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

// ---- 讨论原话 ----

/** 一条讨论记录在哪一轮：先按回答里的派活编号找，没答完的按编号 `<讨论编号>-<轮>-<序号>` 认。 */
export function talkRound(talk: Talk, recordId: string): TalkRound | null {
  const hit = talk.rounds.find((r) => r.answers.some((a) => a.record === recordId));
  if (hit) return hit;
  const m = /-(\d+)-\d+$/.exec(recordId.startsWith(`${talk.id}-`) ? recordId.slice(talk.id.length) : "");
  return m ? talk.rounds.find((r) => r.round === Number(m[1])) ?? null : null;
}
