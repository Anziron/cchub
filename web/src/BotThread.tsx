import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { BotCard } from "./BotCard.tsx";
import { BotComposer } from "./BotComposer.tsx";
import type { BotChat } from "./botStore.ts";
import {
  botView,
  clockText,
  dayLabel,
  fillFollowup,
  followupReport,
  pendingFor,
  pendingLocks,
  pendingStage,
  pendingText,
  typable,
  undoOffer,
  type BotItem,
  type NoticeLine,
  type Pairs,
  type PendingInput,
  type ReportItem,
  type ReportLine,
  type StatusLine,
  type UserLine,
} from "./bots.ts";
import { Dropdown, MenuItem } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import { Markdown, WebLink } from "./Markdown.tsx";
import { openUrl, pageVisible } from "./platform.ts";
import type { Store } from "./store.ts";

/** 先画最后这么多条，往上翻到顶每次再补这么多（日报一条就很长）。 */
const VISIBLE_ITEMS = 40;

/** 点击走到会随时间变的那几步（30 秒没回显要改说法、60 秒没下文不再等）时，时间每秒走。 */
const timing = (chat: BotChat, pending: PendingInput[] = chat.pending) =>
  pending.some((p) => ["sending", "delivered", "echoed"].includes(pendingStage(p, chat.lines, chat.running, Date.now())));

/** 现在的时间：卡片剩多久每 30 秒走一次；`fast` 时每秒走。窗口看不见时不走。 */
function useNow(fast: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => { if (pageVisible()) setNow(Date.now()); }, fast ? 1000 : 30000);
    const onVisible = () => { if (pageVisible()) setNow(Date.now()); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [fast]);
  return now;
}

/** 条目上的按钮（有用、没用）：有图标的画图标，字放在提示里。 */
const ITEM_ICONS: Record<string, string> = { useful: "thumbUp", useless: "thumbDown" };

/**
 * 条目上的按钮：bot 服务给的（有用、没用），和「细说」——只在“第 N 条”会落到的那份日报上有（见 `followupReport`），
 * 点了把“第 N 条细说”填进输入框，回车才发（追问要花钱，用户 12-14 定）。
 */
function ItemActions({ store, chat, report, item, actions, followup, seen, now }: { store: Store; chat: BotChat; report: ReportLine; item: ReportItem; actions: Pairs; followup: boolean; seen: number; now: number }) {
  const pending = pendingFor(chat.pending, (a) => a.kind === "item" && a.n === report.n && a.no === item.no);
  const stage = pending ? pendingStage(pending, chat.lines, chat.running, now) : undefined;
  const locked = chat.syncing || (stage !== undefined && pendingLocks(stage));
  return (
    <span className="bot-item-acts">
      {actions.map(([action, label]) => {
        const icon = ITEM_ICONS[action];
        const busy = locked && pending?.action.kind === "item" && pending.action.action === action;
        return (
          <button
            key={action}
            type="button"
            className={`${icon ? "bot-icon-btn" : "bot-text-btn"}${busy ? " busy" : ""}`}
            title={`第 ${item.no} 条${label}`}
            aria-label={`第 ${item.no} 条${label}`}
            disabled={locked}
            onClick={() => store.bots.act(chat.key, { kind: "item", action, n: report.n, no: item.no, label }, seen)}
          >
            {icon ? <Icon name={icon} size={14} /> : label}
          </button>
        );
      })}
      {followup ? (
        <button
          type="button"
          className="bot-text-btn"
          title={`追问第 ${item.no} 条：填进输入框，回车发出`}
          disabled={chat.syncing}
          onClick={() => store.fillDraft(chat.key, fillFollowup(store.draft(chat.key), item.no))}
        >
          细说
        </button>
      ) : null}
      {pending && stage && stage !== "done" && !pendingLocks(stage) ? <small className={`bot-pending ${stage}`}>{pendingText(stage, pending)}</small> : null}
    </span>
  );
}

function Item({ item, children }: { item: ReportItem; children?: ReactNode }) {
  return (
    <li className={`bot-item${item.highlight ? " hl" : ""}`}>
      <div className="bot-item-head">
        <span className="no">{item.no}</span>
        {item.url ? <WebLink url={item.url}>{item.title}</WebLink> : <b>{item.title}</b>}
        {item.score !== undefined ? <span className="score" title="分数">{item.score}</span> : null}
        {item.tags.map((tag, i) => <span key={i} className="tag">{tag}</span>)}
        {children}
      </div>
      {item.text ? <p className="text">{item.text}</p> : null}
      {item.note ? <p className="note">{item.note}</p> : null}
      {item.meta.length || item.memory.length ? (
        <div className="bot-item-meta">
          {item.meta.map((m, i) => <span key={i}>{m}</span>)}
          {item.memory.length ? <span title="这一条用到了 bot 记下的这些偏好">用到记忆 {item.memory.join("、")}</span> : null}
        </div>
      ) : null}
    </li>
  );
}

/** 一份日报：摘要、说明、条目（收起的放进“其余 N 条”）、全文。条目上有有用 / 没用，最新一份上还有细说。 */
function Report({ store, chat, line, followup, seen, now }: { store: Store; chat: BotChat; line: ReportLine; followup: boolean; seen: number; now: number }) {
  const { result } = line;
  const shown = result.items.filter((item) => !item.folded);
  const folded = result.items.filter((item) => item.folded);
  const item = (it: ReportItem) => (
    <Item key={it.no} item={it}>
      {line.itemActions.length || followup ? <ItemActions store={store} chat={chat} report={line} item={it} actions={line.itemActions} followup={followup} seen={seen} now={now} /> : null}
    </Item>
  );
  return (
    <article className="bot-msg bot-report">
      <div className="bot-head"><b>{line.title}</b><time dateTime={new Date(line.at).toISOString()}>{clockText(line.at, now)}</time></div>
      {result.summary ? <p className="bot-summary">{result.summary}</p> : null}
      {result.meta.length ? <div className="bot-chips">{result.meta.map((m, i) => <span key={i}>{m}</span>)}</div> : null}
      {shown.length ? <ol className="bot-items">{shown.map(item)}</ol> : null}
      {folded.length ? (
        <details className="bot-fold">
          <summary><Icon name="chev" size={11} className="chev" />其余 {folded.length} 条</summary>
          <ol className="bot-items">{folded.map(item)}</ol>
        </details>
      ) : null}
      {result.document ? (
        <details className="bot-fold bot-doc">
          <summary><Icon name="chev" size={11} className="chev" />全文</summary>
          <Markdown text={result.document} />
        </details>
      ) : null}
    </article>
  );
}

/** 你说的话（bot 回显的）。`thinking`：你在输入框里打的，bot 收下了、还没回话（理解要 1～3 秒）。 */
function UserMessage({ line, status, thinking, now }: { line: UserLine; status?: StatusLine; thinking: boolean; now: number }) {
  return (
    <div className="bot-user">
      <div className="user"><div className="user-text">{line.text}</div></div>
      <div className="bot-user-meta">
        {line.via.node ? <span>{line.via.node}</span> : null}
        <time dateTime={new Date(line.at).toISOString()}>{clockText(line.at, now)}</time>
        {status ? <span className={`bot-status ${status.state}`}>{status.state === "working" ? <i className="state busy" /> : null}{status.text}</span>
          : thinking ? <span className="bot-status working"><i className="state busy" />bot 正在想…</span> : null}
      </div>
    </div>
  );
}

/**
 * 你刚打的、bot 还没回显的话：发送中、已送达、bot 服务停了（恢复后处理）、没送到或 30 秒没处理（能重发：同一个编号，
 * bot 服务按编号只办一次）。回显了就换成对话里那一行。
 */
function PendingSay({ store, chat, pending, now }: { store: Store; chat: BotChat; pending: PendingInput; now: number }) {
  const stage = pendingStage(pending, chat.lines, chat.running, now);
  if (pending.action.kind !== "text" || stage === "echoed" || stage === "done") return null;
  const retry = stage === "failed" || stage === "stuck";
  return (
    <div className="bot-user pending">
      <div className="user"><div className="user-text">{pending.action.text}</div></div>
      <div className="bot-user-meta">
        <span className={`bot-pending ${stage}`}>{stage === "stuck" ? "30 秒了 bot 还没处理" : pendingText(stage, pending)}</span>
        {retry ? <button type="button" className="link-btn" onClick={() => store.bots.retry(chat.key, pending.id)}>重发</button> : null}
      </div>
    </div>
  );
}

function Notice({ line, now }: { line: NoticeLine; now: number }) {
  return (
    <div className={`bot-notice ${line.level}`}>
      <div className="bot-head"><b>{line.title}</b><time dateTime={new Date(line.at).toISOString()}>{clockText(line.at, now)}</time></div>
      <p>{line.text}</p>
    </div>
  );
}

/** 快捷回复落在哪：放「细说」的日报、放「撤回」的回话（都是 `n`，没有为 null）。 */
interface Quick {
  followup: number | null;
  undo: number | null;
}

function ItemView({ store, chat, item, quick, seen, now }: { store: Store; chat: BotChat; item: BotItem; quick: Quick; seen: number; now: number }) {
  switch (item.kind) {
    case "report":
      return <Report store={store} chat={chat} line={item.line} followup={item.line.n === quick.followup} seen={seen} now={now} />;
    case "card":
      return <BotCard store={store} chat={chat} card={item.line} state={item.state} seen={seen} now={now} />;
    case "user": {
      const id = item.line.id;
      const pending = chat.pending.find((p) => p.id === id && p.action.kind === "text");
      return <UserMessage line={item.line} status={item.status} thinking={!!pending && pendingStage(pending, chat.lines, chat.running, now) === "echoed"} now={now} />;
    }
    case "reply":
      return (
        <div className="bot-msg bot-reply">
          <Markdown text={item.line.text} />
          {item.line.n === quick.undo ? (
            <button type="button" className="bot-text-btn bot-undo" title="撤掉刚才记下的（发一句“撤回”）" disabled={chat.syncing} onClick={() => store.bots.say(chat.key, "撤回", seen)}>撤回</button>
          ) : null}
          <time dateTime={new Date(item.line.at).toISOString()}>{clockText(item.line.at, now)}</time>
        </div>
      );
    case "status":
      return <p className={`bot-line bot-status ${item.line.state}`}>{item.line.text} · {clockText(item.line.at, now)}</p>;
    case "notice":
      return <Notice line={item.line} now={now} />;
    case "settings":
      return <p className="bot-line">{item.line.muted ? "已静音：这个 bot 的消息不再弹通知" : "已打开通知"} · {clockText(item.line.at, now)}</p>;
  }
}

/** bot 的对话：bot 在左、你在右，按天分隔。在底部时跟着新消息走，往上翻了就不打扰。 */
function BotThread({ store, chat }: { store: Store; chat: BotChat }) {
  const view = botView(chat.lines);
  const now = useNow(timing(chat));
  const ref = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  // 最近一次用户滚动操作的时间：只有用户在滚时，往上才算离开底部（排版也会让 scrollTop 变小）。
  const intent = useRef(0);
  const dragging = useRef(false);
  const markIntent = () => { intent.current = performance.now(); };
  const [away, setAway] = useState(false);
  const [shown, setShown] = useState(VISIBLE_ITEMS);
  const hidden = Math.max(0, view.items.length - shown);
  const items = hidden ? view.items.slice(hidden) : view.items;
  // 快捷回复：你打的字还没回话时不放「撤回」（撤的可能就是那一句办的事）。
  const saying = chat.pending.some((p) => p.action.kind === "text" && pendingStage(p, chat.lines, chat.running, now) !== "done");
  const quick: Quick = typable(chat.key)
    ? { followup: followupReport(chat.lines, view.seen), undo: saying ? null : undoOffer(chat.lines, now) }
    : { followup: null, undo: null };

  // 打开着、窗口看得见就算看过了；新消息到了也一样。
  const last = chat.lines[chat.lines.length - 1]?.n ?? 0;
  useEffect(() => {
    const read = () => { if (pageVisible()) store.bots.markRead(chat.key); };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [store, chat.key, last]);

  // 你发了话：回到底部看它。
  const lastSaid = chat.pending.filter((p) => p.action.kind === "text").at(-1)?.id;
  useLayoutEffect(() => {
    if (!lastSaid) return;
    pinned.current = true;
    setAway(false);
  }, [lastSaid]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });
  // 卡片状态、展开收起、图片让内容变高：贴底时就地拉回底部，不等下一帧。
  useEffect(() => {
    if (!ref.current || !column.current) return;
    const observer = new ResizeObserver(() => {
      const el = ref.current;
      if (el && pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(column.current);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  // 补上更早的内容后保持当前看到的位置不跳。
  const anchor = useRef<number | null>(null);
  const showMore = () => {
    if (!hidden || anchor.current != null) return;
    anchor.current = ref.current ? ref.current.scrollHeight - ref.current.scrollTop : null;
    setShown((n) => n + VISIBLE_ITEMS);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (anchor.current == null || !el) return;
    el.scrollTop = el.scrollHeight - anchor.current;
    lastTop.current = el.scrollTop;
    anchor.current = null;
  }, [shown]);

  let day = "";
  return (
    <div className="stream-wrap">
      <section
        className="stream bot-stream"
        aria-label={`${chat.title} 的消息`}
        ref={ref}
        onWheel={markIntent}
        onTouchStart={markIntent}
        onTouchMove={markIntent}
        onKeyDown={markIntent}
        onPointerDown={(event) => {
          markIntent();
          if (event.target !== event.currentTarget) return;
          dragging.current = true;
          addEventListener("pointerup", () => { dragging.current = false; }, { once: true });
        }}
        onClick={(event) => {
          // 展开日报的其余条目、全文：从点的地方往下展开，不拉到底。
          if ((event.target as Element).closest("summary")) pinned.current = false;
        }}
        onScroll={(event) => {
          const el = event.currentTarget;
          const byUser = dragging.current || performance.now() - intent.current < 300;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) pinned.current = true;
          else if (byUser && el.scrollTop < lastTop.current - 1) pinned.current = false;
          lastTop.current = el.scrollTop;
          setAway(!pinned.current);
          if (el.scrollTop < 300 && !pinned.current) showMore();
        }}
      >
        <div className="bot-column" ref={column}>
          {hidden ? <button type="button" className="show-earlier" onClick={showMore}>显示更早的 {hidden} 条</button> : null}
          {!view.items.length ? <p className="bot-empty">{chat.syncing || !chat.attached ? "正在读取…" : "还没有消息。"}</p> : null}
          {items.map((item) => {
            const label = dayLabel(item.line.at, now);
            const divider = label !== day ? <div className="bot-day"><span>{label}</span></div> : null;
            day = label;
            return (
              <Fragment key={item.line.n}>
                {divider}
                <ItemView store={store} chat={chat} item={item} quick={quick} seen={view.seen} now={now} />
              </Fragment>
            );
          })}
          {chat.pending.map((p) => <PendingSay key={p.id} store={store} chat={chat} pending={p} now={now} />)}
        </div>
      </section>
      {away ? (
        <button type="button" className="to-bottom" aria-label="回到底部" title="回到底部" onClick={() => {
          pinned.current = true;
          setAway(false);
          ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: "smooth" });
        }}>
          <Icon name="arrowDown" size={16} />
        </button>
      ) : null}
    </div>
  );
}

/** 顶栏右边的铃铛：静音 / 打开通知，所有设备一起生效（写进 bot 的对话）。 */
function Bell({ store, chat, muted, seen }: { store: Store; chat: BotChat; muted: boolean; seen: number }) {
  const pending = pendingFor(chat.pending, (a) => a.kind === "settings");
  const now = useNow(!!pending && timing(chat, [pending]));
  const stage = pending ? pendingStage(pending, chat.lines, chat.running, now) : undefined;
  const locked = chat.syncing || (stage !== undefined && pendingLocks(stage));
  const label = muted ? "打开通知" : "静音";
  const title = pending && stage && stage !== "done" ? pendingText(stage, pending) : muted ? "已静音：这个 bot 的消息不弹通知（所有设备）。点一下打开" : "静音这个 bot：消息照常进对话，不弹通知（所有设备）";
  return (
    <button type="button" className={`icon bot-bell${muted ? " on" : ""}${locked ? " busy" : ""}`} aria-label={label} aria-pressed={muted} title={title} disabled={locked} onClick={() => store.bots.act(chat.key, { kind: "settings", muted: !muted }, seen)}>
      <Icon name={muted ? "bellOff" : "bell"} size={15} />
    </button>
  );
}

/** bot 视图的主区域：顶栏、提示、对话。 */
export function BotMain({ store }: { store: Store }) {
  const chat = store.bots.selected ? store.bots.chats.get(store.bots.selected) : undefined;
  const conn = store.connection;
  const view = chat ? botView(chat.lines) : undefined;
  return (
    <>
      <header className="top">
        <button className="icon drawer-open" aria-label="bot 列表" onClick={() => store.openDrawer()}><Icon name="back" /></button>
        <div className="crumb"><b>{chat?.title ?? "Bot"}</b></div>
        {chat && view ? (
          <div className="top-right">
            {view.links.length ? (
              <Dropdown className="bot-links" label="打开链接" button={<><Icon name="external" size={15} /><Icon name="down" size={11} /></>}>
                {(close) => view.links.map(([label, url]) => <MenuItem key={url} icon="external" label={label} onClick={() => { close(); openUrl(url); }} />)}
              </Dropdown>
            ) : null}
            <Bell store={store} chat={chat} muted={view.muted} seen={view.seen} />
          </div>
        ) : null}
      </header>
      {conn === "disconnected" || (conn === "connecting" && store.url) ? (
        <div className="notice on"><Icon name="alert" /><span>与服务器的连接已断开，显示的是本机存的。正在重连…</span></div>
      ) : null}
      {chat && !chat.running ? (
        <div className="notice on"><Icon name="alert" /><span>bot 服务没在运行：你点的、说的会先收下，恢复后处理。</span></div>
      ) : null}
      {store.error ? (
        <div className="notice on"><Icon name="alert" /><span>{store.error}</span><button onClick={() => store.dismissError()}>知道了</button></div>
      ) : null}
      <div className="body">
        <div className="chat">
          {chat ? (
            <>
              <BotThread key={chat.key} store={store} chat={chat} />
              {view && typable(chat.key) ? <BotComposer key={chat.key} store={store} chat={chat} seen={view.seen} hint={view.hint} /> : null}
            </>
          ) : (
            <div className="bot-none">
              <Icon name="bot" size={28} />
              <p>{store.bots.selected ? (store.bots.available ? "这个 bot 已经不在服务器的列表里了。" : "正在读取…") : "在左边选一个 bot，看它发来的日报、建议和提醒。"}</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
