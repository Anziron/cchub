/**
 * bot 对话的状态：每个 bot 的对话日志、你点了还没办完的按钮、已读。`store.ts` 持有一个实例（`store.bots`），
 * 把 `@` 键的事件和列表里的 `bots` 转给它；输入照旧只走 `store.ts` 的 `input()`（带 id、登记回执）。
 * 规矩在 `bots.ts` 开头。
 */
import type { BotInfo } from "./generated/BotInfo.ts";
import type { UiEvent } from "./generated/UiEvent.ts";
import { botAckReason, botOrder, fitsInput, inputLine, insertLine, isBotKey, openCards, parseLine, pendingStage, typable, unreadCount, type BotAction, type BotLine, type PendingInput } from "./bots.ts";
import { saved } from "./storage.ts";
import type { AckResult } from "./uplink.ts";

export interface BotChat {
  key: string;
  title: string;
  /** 列表给的对话日志更新时间（Unix 秒）；还没有日志时为 null。 */
  updated: number | null;
  /** bot 服务在不在（列表的 `running`、订阅后的 `status`）。不在时点的按钮照样收下，恢复后处理。 */
  running: boolean;
  attached: boolean;
  /** 同步中：订阅回了 `attached`、还没追上（`synced`）。显示的可能是旧的，卡片锁住。 */
  syncing: boolean;
  /** 按 `n` 排好、去过重。 */
  lines: BotLine[];
  /** 你点了、还没办完的按钮（只在内存里）。 */
  pending: PendingInput[];
}

/** `store.ts` 给的：发输入（只走它的 `input()`）、订阅、刷新界面。 */
export interface BotHost {
  input(key: string, line: string, onAck: (error: AckResult | null) => void, id: string): void;
  attach(key: string): void;
  changed(): void;
}

/** 两次点击点的是不是同一个东西（同一张卡片、同一条、静音开关）：新点的顶替旧的。 */
function sameTarget(a: BotAction, b: BotAction): boolean {
  if (a.kind === "card" && b.kind === "card") return a.card === b.card;
  if (a.kind === "item" && b.kind === "item") return a.n === b.n && a.no === b.no;
  return a.kind === "settings" && b.kind === "settings";
}

export class BotStore {
  chats = new Map<string, BotChat>();
  /** bot 视图里打开的对话。 */
  selected: string | null = null;
  private read = saved.botRead.get();
  private url: string | null = null;
  private host: BotHost;

  constructor(host: BotHost) {
    this.host = host;
  }

  /** 服务器配了 bot（列表里至少一个）；旧 hubd、没配的不显示 bot。 */
  get available(): boolean {
    return this.chats.size > 0;
  }

  /** 列表顺序（见 `botOrder`）。 */
  list(): BotChat[] {
    return botOrder([...this.chats.values()]);
  }

  /**
   * 连上服务器（`hub.connect` 之后）：先按上次的列表订阅，连不上时也能从本机缓存看；列表到了再对齐。
   * 换了服务器就丢掉别的服务器的。
   */
  restore(url: string): void {
    if (url !== this.url) {
      // 第一次连接时保留已经选好的（手机上点通知打开，可能赶在连接之前）。
      if (this.url !== null) {
        this.chats.clear();
        this.selected = null;
      }
      this.url = url;
      const last = saved.bots.get();
      if (last.url === url) for (const bot of last.bots ?? []) if (isBotKey(bot.id)) this.chat(bot.id, bot.title);
    }
    for (const chat of this.chats.values()) this.attach(chat);
  }

  /** 会话列表到了。`bots` 没带（旧 hubd、没配 bot 目录）或是空的：不显示 bot。 */
  setList(bots: BotInfo[] | null | undefined): void {
    const listed = (bots ?? []).filter((bot) => isBotKey(bot.id));
    const keys = new Set(listed.map((bot) => bot.id));
    for (const key of this.chats.keys()) if (!keys.has(key)) this.chats.delete(key);
    if (this.selected && !keys.has(this.selected)) this.selected = null;
    for (const bot of listed) {
      const chat = this.chat(bot.id, bot.title);
      chat.title = bot.title;
      chat.updated = bot.updated;
      chat.running = bot.running;
      this.attach(chat);
    }
    // 不在列表里的 bot 的已读也删掉，免得越积越多。
    if (Object.keys(this.read).some((key) => !keys.has(key))) this.saveRead(Object.fromEntries(Object.entries(this.read).filter(([key]) => keys.has(key))));
    if (this.url !== null) saved.bots.set({ url: this.url, bots: listed.map((bot) => ({ id: bot.id, title: bot.title })) });
  }

  private chat(key: string, title: string): BotChat {
    let chat = this.chats.get(key);
    if (!chat) {
      chat = { key, title, updated: null, running: true, attached: false, syncing: false, lines: [], pending: [] };
      this.chats.set(key, chat);
    }
    return chat;
  }

  private attach(chat: BotChat): void {
    if (chat.attached) return;
    chat.attached = true;
    this.host.attach(chat.key);
  }

  /** `@` 键的事件（`store.ts` 转来的）；返回 `false` 表示界面不用刷新。 */
  onEvent(event: UiEvent): boolean | void {
    if (!("session" in event) || !event.session) return false;
    const chat = this.chats.get(event.session);
    if (!chat) return false;
    switch (event.type) {
      case "event": {
        const line = parseLine(event.payload);
        if (!line || !insertLine(chat.lines, line)) return false;
        this.settle(chat);
        break;
      }
      case "status":
        chat.running = event.running;
        break;
      case "attached":
        chat.syncing = true;
        break;
      case "synced":
        chat.syncing = false;
        // 第一次在这台设备上看到的 bot：已有的都算读过，不然一上来就是几十条未读。
        if (this.read[chat.key] === undefined) this.saveRead({ ...this.read, [chat.key]: lastN(chat) });
        break;
      case "reset":
        // 本机缓存接不上服务器上的日志（bot 服务整理日志换了文件）：清空，客户端已经从头重订。
        chat.lines = [];
        chat.syncing = true;
        break;
      default:
        return false;
    }
  }

  /** 点按钮。`seen` 是界面画出来的最后一行的 `n`。同一个东西上次点的还没办完时，界面已经锁住按钮。 */
  act(key: string, action: BotAction, seen: number): void {
    const chat = this.chats.get(key);
    if (!chat) return;
    const line = inputLine(action, seen);
    const pending: PendingInput = { id: crypto.randomUUID(), action, line, sentAt: Date.now() };
    chat.pending = [...chat.pending.filter((p) => !sameTarget(p.action, action)), pending];
    this.transmit(chat, pending, line);
  }

  /**
   * 输入框里打的字（去掉首尾空白）。空的、太长的（hubd 不收）、同步中的（显示的可能是旧的，`seen` 不准）、
   * bot 服务自己的对话（见 `typable`）不发，返回 `false`。每句各等各的，不顶替前一句。
   */
  say(key: string, text: string, seen: number): boolean {
    const chat = this.chats.get(key);
    const said = text.trim();
    if (!chat || !said || chat.syncing || !typable(key)) return false;
    const action: BotAction = { kind: "text", text: said };
    const line = inputLine(action, seen);
    if (!fitsInput(line)) return false;
    const pending: PendingInput = { id: crypto.randomUUID(), action, line, sentAt: Date.now() };
    chat.pending = [...chat.pending, pending];
    this.transmit(chat, pending, line);
    return true;
  }

  /** 重发没送到、太久没处理的那句：同一个编号、同一行（bot 服务和 hubd 都按编号只办一次）。 */
  retry(key: string, id: string): void {
    const chat = this.chats.get(key);
    const old = chat?.pending.find((p) => p.id === id);
    if (!chat || !old?.line) return;
    const pending: PendingInput = { id, action: old.action, line: old.line, sentAt: Date.now() };
    chat.pending = chat.pending.map((p) => (p === old ? pending : p));
    this.transmit(chat, pending, old.line);
  }

  /** 发出去（只走 `store.ts` 的 `input()`），回执到了记下结果。 */
  private transmit(chat: BotChat, pending: PendingInput, line: string): void {
    this.host.input(chat.key, line, (error) => {
      if (error) pending.error = botAckReason(error);
      else pending.ackAt = Date.now();
      chat.pending = [...chat.pending];
      this.host.changed();
    }, pending.id);
    this.host.changed();
  }

  /** 去掉办完的点击（卡片状态、回话到了，或等太久）。 */
  private settle(chat: BotChat): void {
    const now = Date.now();
    if (chat.pending.some((p) => pendingStage(p, chat.lines, chat.running, now) === "done")) {
      chat.pending = chat.pending.filter((p) => pendingStage(p, chat.lines, chat.running, now) !== "done");
    }
  }

  /** 看过了：打开着、窗口看得见时由界面调用。 */
  markRead(key: string): void {
    const chat = this.chats.get(key);
    if (!chat) return;
    const n = lastN(chat);
    if (n <= (this.read[key] ?? 0)) return;
    this.saveRead({ ...this.read, [key]: n });
    this.host.changed();
  }

  unread(chat: BotChat): number {
    const read = this.read[chat.key];
    return read === undefined ? 0 : unreadCount(chat.lines, read);
  }

  /** 所有 bot 里等你批准的卡片数（图标栏的角标）。 */
  openCount(now = Date.now()): number {
    let count = 0;
    for (const chat of this.chats.values()) count += openCards(chat.lines, now).length;
    return count;
  }

  private saveRead(read: Record<string, number>): void {
    this.read = read;
    saved.botRead.set(read);
  }
}

const lastN = (chat: BotChat) => chat.lines[chat.lines.length - 1]?.n ?? 0;
