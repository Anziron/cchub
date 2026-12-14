/**
 * bot 对话的纯逻辑：把对话日志的行变成界面要显示的东西，算卡片状态、过期、未读、`seen`，拼发给 bot 的输入。
 * 状态由 `botStore.ts` 持有，组件在 `BotList.tsx`、`BotThread.tsx`、`BotCard.tsx`。
 *
 * 每个 bot 一份只追加的对话日志，hubd 跟读它，按键 `@<bot>` 推过来（同会话的订阅、本机缓存、断线续订）。
 * 行格式由 bot 服务定（“bot 目录约定 v1”，样本和格式快照在 testdata/bots/，只加不改）：每行一个 JSON 对象，
 * 带 `v`（1）、`n`（bot 自己的递增编号）、`at`（UTC，精确到秒）、`kind`、`src`，可带 `notify`（通知由 Rust 客户端弹，
 * 见 client/src/bot_alerts.rs）。解析不了的行（写了一半被封住的）、不认识的种类跳过；枚举加了新取值照样显示它的文字。
 *
 * 规矩：
 * - 行按 `n` 排序、去重：本机缓存回放和从头重订都可能重复。
 * - 卡片的状态行管它前面最近一张同编号的卡片（过期后重提编号不变，会再发一张）。没有状态行就是等你批准；
 *   到了 `expires` 不等过期那一行就变灰、不能点（bot 服务那边同样按到期时间拒）。状态行带按钮的（失败可重新批准）
 *   没到期照样能点。
 * - 卡片的 `fields` 是待批准清单 `content_hash` 覆盖的全部字段，一项不少地显示（你批准的就是你看到的）。
 * - `seen`：发输入时屏幕上画出的最后一行的 `n`，随输入发给 bot，“要”“第 N 条”只认你看到过的。
 * - 已读按设备记（`cchub.botRead`：bot 键 → n），未读只数 bot 发来的消息（日报、卡片、回话、提醒）。
 * - 你点的按钮：发出 → 回执（已送达）→ bot 回显成一行 user（已收下）→ 卡片状态或回话到了才算办完，期间按钮锁住。
 * - 你打的字（输入框，第六阶段第 12 步）：`{"kind":"text",…}`，同样回执 → 回显；这句话的回话、进度，或之后的卡片状态、
 *   设置到了算办完（“要”“静音”办成了不回话）。没送到、30 秒没处理的重发用同一个编号（bot 服务按编号只办一次）。
 *   一条最多 16KB（UTF-8），同步中、“系统”这类 bot 服务自己的对话不发。
 * - 快捷回复只有两处（用户 12-14 定）：「撤回」放在最近一条带撤回提示的回话上，「细说」放在“第 N 条”会落到的那份日报上
 *   （填进输入框，不直接发）。卡片下不放：按“第 N 张”填字时，界面和 bot 服务数卡片的办法不一样（确认卡不算），会办错卡。
 */
import type { AckResult } from "./uplink.ts";

/** bot 键的前缀（protocol 的 `BOT_PREFIX`）；会话 ID 不带它，两种键撞不上。 */
export const BOT_PREFIX = "@";
/** “系统”对话：账号不可用、运行失败、bot 服务停了这类提醒，列表里排最后。 */
export const SYSTEM_BOT = "@_system";

export const isBotKey = (key: string | null | undefined): key is string => !!key && key.startsWith(BOT_PREFIX);

/**
 * 能不能在这个对话里打字。名字以 `_` 开头的是 bot 服务自己的对话（“系统”“派活”）：只认静音、撤回这几句，
 * 静音有铃铛，所以不给输入框（用户 12-14 定）。
 */
export const typable = (key: string): boolean => isBotKey(key) && !key.startsWith(`${BOT_PREFIX}_`);

/** `[键, 显示的字]` 的列表：卡片的字段和按钮、条目按钮、链接。 */
export type Pairs = [string, string][];

interface Base {
  n: number;
  /** Unix 毫秒。 */
  at: number;
  notify: boolean;
}

export interface ReportItem {
  /** 在 `result.items` 里的位置，从 1 数：条目按钮按它告诉 bot 是第几条。 */
  no: number;
  title: string;
  url?: string;
  score?: number | string;
  highlight: boolean;
  tags: string[];
  text?: string;
  note?: string;
  meta: string[];
  folded: boolean;
  memory: string[];
}

export interface ReportResult {
  summary?: string;
  meta: string[];
  items: ReportItem[];
  /** `result.items` 原来有几条（含认不出的）：bot 服务认“带条目的日报”按它。 */
  count: number;
  document?: string;
}

export type ReportLine = Base & { kind: "report"; routine: string; run: string; title: string; result: ReportResult; itemActions: Pairs };
export type CardLine = Base & { kind: "card"; card: string; title: string; text: string; fields: Pairs; hash: string; expires: number; actions: Pairs };
export type CardStateLine = Base & { kind: "card_state"; card: string; state: string; text?: string; actions?: Pairs; newCard?: string };
export type UserLine = Base & { kind: "user"; id: string; text: string; seen: number; via: { login: string; node: string } };
export type ReplyLine = Base & { kind: "reply"; text: string; for?: string };
export type StatusLine = Base & { kind: "status"; for: string; state: string; text: string };
export type NoticeLine = Base & { kind: "notice"; level: string; title: string; text: string };
export type SettingsLine = Base & { kind: "settings"; muted: boolean; hint?: string; links: Pairs };

export type BotLine = ReportLine | CardLine | CardStateLine | UserLine | ReplyLine | StatusLine | NoticeLine | SettingsLine;

// ---- 解析 ----

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const optStr = (v: unknown): string | undefined => (isStr(v) && v ? v : undefined);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : []);

function pairs(v: unknown): Pairs | null {
  if (!Array.isArray(v)) return null;
  return v.every((p) => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isStr(p[1])) ? (v as Pairs) : null;
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** 日志里的时间（`2026-12-11T01:00:12Z`，同 protocol 的 `parse_utc`）→ Unix 毫秒；格式不对为 null。 */
export function parseTime(v: unknown): number | null {
  if (!isStr(v) || !TIME.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function reportItem(v: unknown, index: number): ReportItem | null {
  if (!isObject(v) || !isStr(v.title)) return null;
  const score = typeof v.score === "number" || (isStr(v.score) && v.score) ? (v.score as number | string) : undefined;
  return {
    no: index + 1,
    title: v.title,
    url: isStr(v.url) && /^https?:\/\//i.test(v.url) ? v.url : undefined,
    score,
    highlight: v.highlight === true,
    tags: strList(v.tags),
    text: optStr(v.text),
    note: optStr(v.note),
    meta: strList(v.meta),
    folded: v.folded === true,
    memory: strList(v.memory),
  };
}

function reportResult(v: Json): ReportResult {
  const items = Array.isArray(v.items) ? v.items : [];
  return {
    summary: optStr(v.summary),
    meta: strList(v.meta),
    // 认不出的条目不显示，但不挪别的条目的编号。
    items: items.flatMap((item, i) => reportItem(item, i) ?? []),
    count: items.length,
    document: optStr(v.document),
  };
}

/** 一行日志 → 界面认得的行；解析不了、不认识的种类、缺必填键的返回 null（不显示，也不算进 `seen`）。 */
export function parseLine(payload: string): BotLine | null {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.v !== 1 || !isCount(raw.n) || !isStr(raw.kind)) return null;
  const at = parseTime(raw.at);
  if (at === null) return null;
  const base: Base = { n: raw.n, at, notify: raw.notify === true };
  switch (raw.kind) {
    case "report": {
      const itemActions = raw.item_actions === undefined ? [] : pairs(raw.item_actions);
      if (!isStr(raw.routine) || !isStr(raw.run) || !isStr(raw.title) || !isObject(raw.result) || !itemActions) return null;
      return { ...base, kind: "report", routine: raw.routine, run: raw.run, title: raw.title, result: reportResult(raw.result), itemActions };
    }
    case "card": {
      const fields = pairs(raw.fields);
      const actions = pairs(raw.actions);
      const expires = parseTime(raw.expires);
      if (!isStr(raw.card) || !isStr(raw.title) || !isStr(raw.text) || !fields || !isStr(raw.hash) || expires === null || !actions) return null;
      return { ...base, kind: "card", card: raw.card, title: raw.title, text: raw.text, fields, hash: raw.hash, expires, actions };
    }
    case "card_state": {
      if (!isStr(raw.card) || !isStr(raw.state)) return null;
      return { ...base, kind: "card_state", card: raw.card, state: raw.state, text: optStr(raw.text), actions: pairs(raw.actions) ?? undefined, newCard: optStr(raw.new_card) };
    }
    case "user": {
      const via = isObject(raw.via) ? raw.via : {};
      if (!isStr(raw.id) || !isStr(raw.text) || !isCount(raw.seen)) return null;
      return { ...base, kind: "user", id: raw.id, text: raw.text, seen: raw.seen, via: { login: isStr(via.login) ? via.login : "", node: isStr(via.node) ? via.node : "" } };
    }
    case "reply":
      if (!isStr(raw.text)) return null;
      return { ...base, kind: "reply", text: raw.text, for: optStr(raw.for) };
    case "status":
      if (!isStr(raw.for) || !isStr(raw.state) || !isStr(raw.text)) return null;
      return { ...base, kind: "status", for: raw.for, state: raw.state, text: raw.text };
    case "notice":
      if (!isStr(raw.level) || !isStr(raw.title) || !isStr(raw.text)) return null;
      return { ...base, kind: "notice", level: raw.level, title: raw.title, text: raw.text };
    case "settings":
      if (typeof raw.muted !== "boolean") return null;
      return { ...base, kind: "settings", muted: raw.muted, hint: optStr(raw.hint), links: pairs(raw.links) ?? [] };
    default:
      return null;
  }
}

/** 按 `n` 插进有序的行列表；同一个 `n` 已经有了就不动。返回有没有插进去。 */
export function insertLine(lines: BotLine[], line: BotLine): boolean {
  let lo = 0;
  let hi = lines.length;
  // 几乎总是追加在末尾，先看最后一行。
  if (hi && lines[hi - 1].n < line.n) lo = hi;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].n < line.n) lo = mid + 1;
    else hi = mid;
  }
  if (lines[lo]?.n === line.n) return false;
  lines.splice(lo, 0, line);
  return true;
}

// ---- 显示 ----

export type BotItem =
  | { kind: "report"; line: ReportLine }
  /** `state` 是管这张卡片的最后一条状态行。 */
  | { kind: "card"; line: CardLine; state?: CardStateLine }
  /** `status` 是这条话最新的进度（bot 去查的时候）。 */
  | { kind: "user"; line: UserLine; status?: StatusLine }
  | { kind: "reply"; line: ReplyLine }
  /** 找不到对应那句话的进度，单独显示。 */
  | { kind: "status"; line: StatusLine }
  | { kind: "notice"; line: NoticeLine }
  /** 静音开关变了（第一行 settings 没静音时不显示）。 */
  | { kind: "settings"; line: SettingsLine };

export interface BotView {
  items: BotItem[];
  /** 画出来的最后一行的 `n`（卡片状态、进度折进卡片和那句话里，也算画出来了）；没有为 0。 */
  seen: number;
  /** 最新一行 settings：静音（所有设备一样）、输入框提示、链接（面板）。 */
  muted: boolean;
  hint?: string;
  links: Pairs;
}

/** 对话日志 → 要画的条目。 */
export function botView(lines: BotLine[]): BotView {
  const items: BotItem[] = [];
  const cards = new Map<string, Extract<BotItem, { kind: "card" }>>();
  const users = new Map<string, Extract<BotItem, { kind: "user" }>>();
  let seen = 0;
  let settings: SettingsLine | undefined;
  for (const line of lines) {
    let shown = true;
    switch (line.kind) {
      case "card": {
        const item = { kind: "card" as const, line };
        cards.set(line.card, item);
        items.push(item);
        break;
      }
      case "card_state": {
        const card = cards.get(line.card);
        if (card) card.state = line;
        // 卡片被整理掉（90 天前的）的状态行没有可挂的地方，不画。
        else shown = false;
        break;
      }
      case "user": {
        const item = { kind: "user" as const, line };
        users.set(line.id, item);
        items.push(item);
        break;
      }
      case "status": {
        const user = users.get(line.for);
        if (user) user.status = line;
        else items.push({ kind: "status", line });
        break;
      }
      case "settings":
        if (settings ? settings.muted !== line.muted : line.muted) items.push({ kind: "settings", line });
        settings = line;
        break;
      default:
        items.push({ kind: line.kind, line } as BotItem);
    }
    if (shown) seen = Math.max(seen, line.n);
  }
  return { items, seen, muted: settings?.muted ?? false, hint: settings?.hint, links: settings?.links ?? [] };
}

/** 卡片状态的默认文字（状态行没带 `text` 时用）。 */
const CARD_STATE_TEXT: Record<string, string> = {
  approved: "已批准，还没执行",
  running: "执行中",
  done: "已完成",
  failed: "失败",
  denied: "已拒绝",
  expired: "已过期",
  todo: "待去做",
  superseded: "被新的建议取代",
};

export type CardTone = "open" | "busy" | "done" | "failed" | "closed";

const CARD_TONE: Record<string, CardTone> = { approved: "busy", running: "busy", todo: "busy", done: "done", failed: "failed" };

export interface CardFace {
  /** 头上那行：等你批准，或状态的文字。 */
  label: string;
  tone: CardTone;
  /** 现在能点的按钮（到期、没有了就是空的）；同步中、等 bot 处理时由界面另外锁住。 */
  actions: Pairs;
  /** 按时间已经到期（还没等到过期那一行）。 */
  expired: boolean;
  /** 还能点时剩多久，如“还剩 5 小时”。 */
  remaining?: string;
}

/** 一张卡片现在的样子。 */
export function cardFace(card: CardLine, state: CardStateLine | undefined, now: number): CardFace {
  const offered = state ? state.actions ?? [] : card.actions;
  const expired = !!offered.length && now >= card.expires;
  const actions = expired ? [] : offered;
  if (!state) {
    if (expired) return { label: "已过期", tone: "closed", actions, expired };
    return { label: "等你批准", tone: "open", actions, expired, remaining: `还剩 ${durationText(card.expires - now)}` };
  }
  const label = state.text ?? CARD_STATE_TEXT[state.state] ?? state.state;
  return { label, tone: CARD_TONE[state.state] ?? "closed", actions, expired, remaining: actions.length ? `还剩 ${durationText(card.expires - now)}` : undefined };
}

/** 时长的大概说法：不到 1 分钟、N 分钟、N 小时（两天以内）、N 天。 */
export function durationText(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "不到 1 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

/** 还在等你批准的卡片：后面没有状态行（任何状态都算办过了，同 bot_alerts.rs）、没到期。 */
export function openCards(lines: BotLine[], now: number): CardLine[] {
  const open = new Map<string, CardLine>();
  for (const line of lines) {
    if (line.kind === "card") open.set(line.card, line);
    else if (line.kind === "card_state") open.delete(line.card);
  }
  return [...open.values()].filter((card) => now < card.expires);
}

/** 算未读的：bot 发来的消息。你的话、卡片状态、进度、设置不算。 */
const MESSAGE_KINDS = new Set<BotLine["kind"]>(["report", "card", "reply", "notice"]);

export function unreadCount(lines: BotLine[], read: number): number {
  let count = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i].n > read; i--) if (MESSAGE_KINDS.has(lines[i].kind)) count++;
  return count;
}

/** 列表里那一行的预览：最后一条消息（含你的话）。 */
export function preview(lines: BotLine[], now: number): { text: string; at: number } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    switch (line.kind) {
      case "report":
        return { text: line.result.summary ? `${line.title}：${line.result.summary}` : line.title, at: line.at };
      case "card": {
        let state: CardStateLine | undefined;
        for (const later of lines.slice(i + 1)) if (later.kind === "card_state" && later.card === line.card) state = later;
        const face = cardFace(line, state, now);
        return { text: face.tone === "open" ? `等你批准：${line.title}` : `${line.title}：${face.label}`, at: line.at };
      }
      case "reply":
        return { text: firstLine(line.text), at: line.at };
      case "notice":
        return { text: line.title, at: line.at };
      case "user":
        return { text: `你：${firstLine(line.text)}`, at: line.at };
    }
  }
  return null;
}

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

/** 最后一条消息的时间（排序用）；没有消息为 null。 */
export function lastActivity(lines: BotLine[]): number | null {
  for (let i = lines.length - 1; i >= 0; i--) if (MESSAGE_KINDS.has(lines[i].kind) || lines[i].kind === "user") return lines[i].at;
  return null;
}

/** 列表顺序：最近有消息的在前（没消息的看列表给的更新时间），“系统”对话排最后，同时间按名字。 */
export function botOrder<T extends { key: string; title: string; lines: BotLine[]; updated: number | null }>(chats: T[]): T[] {
  const time = (chat: T) => lastActivity(chat.lines) ?? (chat.updated ?? 0) * 1000;
  return [...chats].sort((a, b) =>
    Number(a.key === SYSTEM_BOT) - Number(b.key === SYSTEM_BOT) || time(b) - time(a) || a.title.localeCompare(b.title, "zh-CN"));
}

/** 现在是不是静音（最新一行 settings）。 */
export function isMuted(lines: BotLine[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.kind === "settings") return line.muted;
  }
  return false;
}

/** 列表里的短时间：今天写几点，昨天，今年写月/日，更早带年份。 */
export function shortWhen(at: number, now: number): string {
  const day = dayLabel(at, now);
  if (day === "今天") return clockText(at, now);
  if (day === "昨天") return day;
  const d = new Date(at);
  return d.getFullYear() === new Date(now).getFullYear() ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 消息旁的时间：今天只写几点，昨天、今年写日期，更早带年份。按本机时区。 */
export function clockText(at: number, now: number): string {
  const d = new Date(at);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = dayLabel(at, now);
  return day === "今天" ? hm : `${day} ${hm}`;
}

/** 日期分隔线上的字：今天、昨天、12月10日、2025年12月10日。 */
export function dayLabel(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === today.getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

// ---- 快捷回复（用户 12-14 定：「撤回」和「细说」，卡片下不放） ----

/** bot 服务办成能撤回的事（反馈、记住）后回话里带的这句，同 bot-demo `chat_input.py` 的 `UNDO_HINT`。 */
export const UNDO_HINT = "说“撤回”可以撤掉";
/** bot 服务只撤一天以内的（同 bot-demo 的 `UNDO_WINDOW`）。 */
const UNDO_FOR_MS = 24 * 3600_000;

/**
 * 放「撤回」的那条回话的 `n`：最近一条带撤回提示的回话，一天以内，而且你后来没再说过话——“撤回”撤的是最近一件，
 * 你又说了别的（可能又办了一件、或已经撤过），旧回话上的「撤回」就不一定撤它了。没有为 null。
 */
export function undoOffer(lines: BotLine[], now: number): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.kind === "user") return null;
    if (line.kind === "reply" && line.text.includes(UNDO_HINT)) return now - line.at < UNDO_FOR_MS ? line.n : null;
  }
  return null;
}

/**
 * 放「细说」的那份日报的 `n`：你说“第 N 条细说”时 bot 服务落到的那份——`seen` 以内最新一份带条目的日报
 * （按原来的条数，含认不出的）。旧日报上不放，不然问的会是新日报的第 N 条。没有为 null。
 */
export function followupReport(lines: BotLine[], seen: number): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.kind === "report" && line.n <= seen && line.result.count > 0) return line.n;
  }
  return null;
}

const FOLLOWUP_FILL = /^第 \d+ 条细说$/;

/** 点「细说」后输入框里的字：空的、只有上次填的就换掉，有别的字就另起一行接在后面（不吞掉你打了一半的话）。 */
export function fillFollowup(draft: string, no: number): string {
  const ask = `第 ${no} 条细说`;
  const kept = draft.trim();
  return !kept || FOLLOWUP_FILL.test(kept) ? ask : `${draft.trimEnd()}\n${ask}`;
}

// ---- 你发给 bot 的 ----

/** 你点的按钮：卡片上的（批准、拒绝）、日报条目上的（有用、没用）、静音；还有输入框里打的字。 */
export type BotAction =
  | { kind: "card"; action: string; card: string; hash: string; label: string }
  | { kind: "item"; action: string; n: number; no: number; label: string }
  | { kind: "settings"; muted: boolean }
  | { kind: "text"; text: string };

/** 发给 bot 的输入行（收件格式 v1 的 `line`）。 */
export function inputLine(action: BotAction, seen: number): string {
  switch (action.kind) {
    case "text":
      return JSON.stringify({ kind: "text", text: action.text, seen });
    case "card":
      return JSON.stringify({ kind: "action", action: action.action, card: action.card, hash: action.hash, seen });
    case "item":
      return JSON.stringify({ kind: "action", action: action.action, item: { n: action.n, no: action.no }, seen });
    case "settings":
      return JSON.stringify({ kind: "settings", muted: action.muted, seen });
  }
}

/** 一条输入最多这么多字节（UTF-8），同 protocol/src/bots.rs 的 `INPUT_LINE_MAX`：超了 hubd 回执 invalid、不写。 */
export const INPUT_LINE_MAX = 16 * 1024;

const encoder = new TextEncoder();

/** 这条输入 hubd 收不收（只看长度；是一行、是 JSON 对象由 `inputLine` 保证）。 */
export const fitsInput = (line: string): boolean => encoder.encode(line).length <= INPUT_LINE_MAX;

/** 本机发出、还没办完的一次点击或一句话。只在内存里：刷新后以日志为准。 */
export interface PendingInput {
  /** 输入的 id：回执、回显的 user 行、回话的 `for` 都是它。 */
  id: string;
  action: BotAction;
  /** 发出的输入行原文：重发时一字不差地再发（同一个编号，bot 服务按编号只办一次）。 */
  line?: string;
  sentAt: number;
  ackAt?: number;
  /** 没写进收件的原因（回执报错、根本没发出去）。 */
  error?: string;
}

/** 回执后这么久还没回显，就当 bot 没处理（可以再点一次）。 */
export const ECHO_WAIT_MS = 30_000;
/** 回执后这么久还没有下文，就不再等（不再锁按钮）。 */
export const SETTLE_WAIT_MS = 60_000;

/**
 * 一次点击走到哪了：
 * - `sending` 发送中；`failed` 没写进收件（可以再点）；
 * - `delivered` 写进收件了、等 bot 处理；`waiting` bot 服务没在运行，恢复后处理；`stuck` 等了 30 秒还没处理（可以再点）；
 * - `echoed` bot 收下了（回显了这句话），等它办完；`done` 办完了（卡片状态、回话、settings 到了，或者等太久），可以删掉。
 */
export type PendingStage = "sending" | "failed" | "delivered" | "waiting" | "stuck" | "echoed" | "done";

export function pendingStage(p: PendingInput, lines: BotLine[], running: boolean, now: number): PendingStage {
  if (p.error) return "failed";
  if (p.ackAt === undefined) return "sending";
  const echo = lines.find((line): line is UserLine => line.kind === "user" && line.id === p.id);
  if (!echo) {
    if (!running) return "waiting";
    return now - p.ackAt < ECHO_WAIT_MS ? "delivered" : "stuck";
  }
  const settled = lines.some((line) => line.n > echo.n && (
    (line.kind === "reply" && line.for === p.id)
    || (p.action.kind === "card" && line.kind === "card_state" && line.card === p.action.card)
    || (p.action.kind === "settings" && line.kind === "settings")
    // 打的字办成了不一定回话：去查、追问先写进度；“要”只出卡片状态，“静音”只出设置。
    || (p.action.kind === "text" && ((line.kind === "status" && line.for === p.id) || line.kind === "card_state" || line.kind === "settings"))));
  return settled || now - p.ackAt >= SETTLE_WAIT_MS ? "done" : "echoed";
}

/** 这一步时按钮锁不锁（等 bot 处理时别重复点；没送到、太久没处理时可以再点）。 */
export const pendingLocks = (stage: PendingStage) => stage === "sending" || stage === "delivered" || stage === "waiting" || stage === "echoed";

/** 这一步显示的字；办完了不显示。 */
export function pendingText(stage: PendingStage, p: PendingInput): string {
  switch (stage) {
    case "sending":
      return "发送中…";
    case "failed":
      return `没送到：${p.error}`;
    case "delivered":
      return "已送达，等 bot 处理…";
    case "waiting":
      return "bot 服务没在运行：已经收下，恢复后处理";
    case "stuck":
      return "bot 还没处理，可以再点一次";
    case "echoed":
      return "bot 正在处理…";
    case "done":
      return "";
  }
}

/** 回执报错 → 界面上的原因。 */
export function botAckReason(error: AckResult): string {
  switch (error) {
    case "invalid":
      return "bot 不认这条消息（格式不对，或服务器上没有这个 bot）";
    case "stalled":
      return "服务器暂时写不进去，稍后再试";
    case "not_running":
      return "bot 服务没在运行";
    case "send":
      return "连接断了，没发出去";
  }
}

/** 一张卡片、一个条目、静音开关上正在等的那次点击（最近的一次）。 */
export function pendingFor(pending: PendingInput[], match: (action: BotAction) => boolean): PendingInput | undefined {
  for (let i = pending.length - 1; i >= 0; i--) if (match(pending[i].action)) return pending[i];
  return undefined;
}
