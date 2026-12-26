import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ownChatOf } from "./agentPage.ts";
import { AnsweredQuestion, AskCard } from "./AskCard.tsx";
import { groupEntries, isGroupThread, isLive, type GroupEntry, type ProcessPart } from "./groupChat.ts";
import { AgentAnswer, AgentRequest, AgentResult, ChangeLine, ClaudeHead, GroupCall, ProcessLine } from "./GroupMessage.tsx";
import { Icon } from "./Icon.tsx";
import { ImageStrip, LOCATE_EVENT, MessageImages, type LocateDetail } from "./ImageViews.tsx";
import { baseName, logItems, type GalleryItem } from "./logImages.ts";
import { linkify, Markdown, WebLink } from "./Markdown.tsx";
import { mentionParts } from "./mention.ts";
import { describeTool, formatDuration, formatTokens, groupTools, searchLinks, type Ask, type Item, type RenderBlock, type Thread, type ToolItem } from "./model.ts";
import { isTouch, pageVisible } from "./platform.ts";
import type { ReminderState } from "./reminders.ts";
import { Step } from "./Step.tsx";
import type { Session, Store } from "./store.ts";

function lineCount(text: unknown): number {
  return typeof text === "string" && text ? text.split("\n").length : 0;
}

export function Diff({ oldText, newText }: { oldText: string; newText: string }) {
  const removed = oldText ? oldText.split("\n") : [];
  const added = newText ? newText.split("\n") : [];
  return (
    <div className="diff">
      {removed.map((line, i) => <div className="d" key={`d${i}`}>- {line}</div>)}
      {added.map((line, i) => <div className="a" key={`a${i}`}>+ {line}</div>)}
    </div>
  );
}

/** 工具结果里的图片 → 缩略图条目，标题用读的文件名。 */
function toolItems(tool: ToolItem, session?: string): GalleryItem[] {
  if (!tool.images?.length) return [];
  const path = typeof tool.input.file_path === "string" ? tool.input.file_path : "";
  return logItems(tool.images, baseName(path), session);
}

/** 错误默认只显示第一行，长内容点开再看。 */
function ErrorBox({ title, text }: { title: string; text: string }) {
  const first = text.split("\n")[0];
  if (first === text && text.length <= 120) {
    return <div className="blocked"><b>{title}</b><code>{text}</code></div>;
  }
  return (
    <details className="blocked error-fold">
      <summary>
        <b>{title}</b>
        <code>{first}</code>
        <Icon name="chev" size={14} className="chev" />
      </summary>
      <pre className="output">{text}</pre>
    </details>
  );
}

/** 网页搜索结果：链接列表（标题 + 域名，点了用系统浏览器打开），后面是模型拿到的摘要。 */
function SearchResult({ result }: { result: string }) {
  const parsed = searchLinks(result);
  if (!parsed) return null;
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
  return (
    <div className="body">
      <ul className="search-links">
        {parsed.links.map((link, i) => (
          <li key={`${i}-${link.url}`}><WebLink url={link.url}>{link.title}</WebLink><small>{host(link.url)}</small></li>
        ))}
      </ul>
      {parsed.rest ? <pre className="output">{linkify(parsed.rest)}</pre> : null}
    </div>
  );
}

/** 被拒绝或中断的调用也是 is_error，不能显示成失败。 */
const notRun = (tool: ToolItem) => /^(The user doesn't want|用户)/.test(tool.result ?? "");
const failed = (tool: ToolItem) => tool.blocked || (tool.isError && !notRun(tool));

const Tool = memo(function Tool({ tool, cwd, session }: { tool: ToolItem; cwd?: string; session?: string }) {
  // 答完的提问是一行“标题：你答 …”（还在等的不画，卡片代表它）。
  if (tool.name === "AskUserQuestion") return <AnsweredQuestion tool={tool} />;
  const { verb, target, icon } = describeTool(tool, cwd);
  const skipped = notRun(tool);
  const isEdit = tool.name === "Edit" && typeof tool.input.new_string === "string";
  const label = (
    <>
      {verb} {target ? <span className="chip">{target}</span> : null}
      {isEdit ? (
        <>
          {" "}<span className="added">+{lineCount(tool.input.new_string)}</span>{" "}
          <span className="removed">−{lineCount(tool.input.old_string)}</span>
        </>
      ) : null}
      {tool.children ? ` · ${tool.children} 次工具调用` : ""}
      {tool.blocked ? " · 被拦截" : skipped ? " · 未执行" : tool.isError ? " · 失败" : ""}
    </>
  );
  const images = toolItems(tool, session);
  // 读到的图一直排在这一行下面；展开只看图片以外的文字（结果里的“[图片]”只是占位），没有就点不开。
  const rest = images.length ? (tool.result ?? "").split("\n").filter((line) => line !== "[图片]").join("\n") : "";
  const body = tool.blocked ? (
    <div className="body"><pre className="output bad">{tool.result}</pre></div>
  ) : images.length ? (
    rest ? <div className="body"><pre className="output">{linkify(rest)}</pre></div> : undefined
  ) : tool.detail ? (
    <div className="body"><Markdown text={tool.detail} /></div>
  ) : isEdit ? (
    <Diff oldText={String(tool.input.old_string ?? "")} newText={String(tool.input.new_string ?? "")} />
  ) : tool.result && tool.name === "WebSearch" && searchLinks(tool.result) ? (
    <SearchResult result={tool.result} />
  ) : tool.result ? (
    <div className="body">
      <pre className="output">{linkify(tool.result)}</pre>
      {tool.truncated ? <em>内容过长，只显示开头</em> : null}
    </div>
  ) : undefined;
  return (
    <>
      <Step icon={icon} label={label} className={failed(tool) ? "failed" : undefined} anchor={tool.id}>{body}</Step>
      {images.length && !tool.blocked ? <ImageStrip items={images} /> : null}
    </>
  );
});

/** 连续的工具调用合并成一行“用了 N 个工具”，展开后逐条显示。 */
const ToolGroup = memo(function ToolGroup({ tools, cwd, active, session }: { tools: ToolItem[]; cwd?: string; active?: ToolItem; session?: string }) {
  const fails = tools.filter(failed).length;
  const verbs = new Map<string, number>();
  for (const tool of tools) {
    const { verb } = describeTool(tool, cwd);
    const key = verb.replace(/：$/, "");
    verbs.set(key, (verbs.get(key) ?? 0) + 1);
  }
  const now = active ? describeTool(active, cwd) : null;
  const label = (
    <>
      {now ? <>正在{now.verb} {now.target ? <span className="chip">{now.target}</span> : null}</> : `用了 ${tools.length} 个工具`}
      <span className="verbs">{[...verbs].map(([verb, n]) => (n > 1 ? `${verb} ${n}` : verb)).join(" · ")}</span>
      {fails ? <span className="fails"> · {fails} 个失败</span> : null}
    </>
  );
  // 收起时把这一组读过的图排在下面，不用展开就能看到。
  const images = tools.flatMap((tool) => (tool.blocked ? [] : toolItems(tool, session)));
  const peek = images.length ? <ImageStrip items={images} className="peek" /> : undefined;
  return (
    <Step icon={now ? "term" : "tasks"} label={label} className={`group-step${fails ? " failed" : ""}${now ? " running" : ""}`} peek={peek} anchor={tools.map((tool) => tool.id).join(" ")}>
      <div className="group-body">{tools.map((tool) => <Tool key={tool.id} tool={tool} cwd={cwd} session={session} />)}</div>
    </Step>
  );
}, (a, b) => a.cwd === b.cwd && a.session === b.session && a.active === b.active && a.tools.length === b.tools.length && a.tools.every((t, i) => t === b.tools[i]));

/**
 * 条目按引用比较（model 里是替换而不是原地改）。session 和 store 是原地修改的稳定对象，
 * 不能直接当依据：审批卡的 `sent` 是原地改的，所以单独作为 prop 传入；cwd、同步中（卡片锁住）同理。
 * `askSent` 组件里不读，只用来让 memo 在卡片的 `sent` / 失效 / 错误 / 同步中变化时重画。
 */
const askKey = (ask: Ask | undefined, syncing: boolean): string | undefined => (ask ? `${ask.sent}|${ask.expired ?? ""}|${ask.error ?? ""}|${syncing}` : undefined);

const ItemView = memo(function ItemView({ item, store, session }: { item: Item; store: Store; session: Session; askSent?: string }) {
  switch (item.kind) {
    case "user":
      return (
        <>
          <UserBubble item={item} turn session={session.id} />
          {item.state === "sending" ? <div className="sent">发送中…</div> : null}
          {item.state === "delivered" ? <div className="sent">已送达</div> : null}
          {item.state === "failed" ? (
            <div className="sent failed">
              {item.error ? `没有发送成功：${item.error}` : "没有发送成功"}
              <button onClick={() => store.retry(session, item.id, item.text)}>重试</button>
            </div>
          ) : null}
        </>
      );
    case "text":
      return <Markdown text={item.text} live={item.live} />;
    case "thinking":
      return <Step icon="think" label="思考过程"><div className="body">{item.text}</div></Step>;
    case "progress":
      return <ProgressNote text={item.text} />;
    case "remind":
      return <Reminder item={item} />;
    case "tool":
      return <Tool tool={item} cwd={session.cwd} session={session.id} />;
    case "ask": {
      const ask = session.thread.asks.get(item.requestId);
      return ask ? <AskCard ask={ask} session={session} store={store} /> : null;
    }
    case "interrupted":
      return <div className="stopped">已中断</div>;
    case "notice":
      return <div className="stopped local-note">{item.text}</div>;
    case "error":
      return <ErrorBox title="这一轮出错了" text={item.text} />;
    case "turn":
      return <TurnLine item={item} />;
  }
});

/**
 * 进度更新：工具调用之间写给你的话（查到了什么、接下来做什么），折成一行“进展”，点开看全文。
 * 不叫“思考过程”：里面不是推理。12-11 试过直接显示，长任务一轮多出十几段，用户嫌冗余；要你动手的话靠 Claude 的提醒。
 */
function ProgressNote({ text }: { text: string }) {
  return <Step icon="think" label="进展"><div className="body"><Markdown text={text} /></div></Step>;
}

const REMINDER: Record<ReminderState, { icon: string; label: string }> = {
  waiting: { icon: "bell", label: "提醒你" },
  done: { icon: "check", label: "已完成" },
  replied: { icon: "check", label: "已回复" },
  past: { icon: "bell", label: "提醒过你" },
};

/**
 * Claude 的提醒（`PushNotification`）：要你动手、它在等的时候醒目显示；你做完了、回了话就打勾变淡，说不准的只变淡
 * （规矩在 `reminders.ts`）。系统通知由客户端另发。
 */
function Reminder({ item: { text, state } }: { item: Extract<Item, { kind: "remind" }> }) {
  const { icon, label } = REMINDER[state];
  return (
    <div className={`remind-note ${state}`} role="note">
      <Icon name={icon} size={15} />
      <span><b>{label}</b>{linkify(text)}</span>
    </div>
  );
}

/** 用户的消息：文字气泡；带截图时图片在上、气泡在下。`turn` 时标出这一轮（侧边的轮次导航按它定位）。 */
function UserBubble({ item, turn, session }: { item: Extract<Item, { kind: "user" }>; turn?: boolean; session?: string }) {
  const images = item.images?.length ? item.images : null;
  const text = item.text;
  return (
    <div className={images ? "user with-images" : "user"} data-turn={turn ? item.id : undefined}>
      {images ? <MessageImages images={images} session={session} seq={item.seq} /> : null}
      {text || !images ? <div className="user-text">{text.includes("@") ? <Mentions text={text} /> : text}</div> : null}
    </div>
  );
}

/** 消息里认得出的 @（钩子会把它当点名，见 `mention.ts`）标成小标签，你一眼看得出这句话会转给谁。 */
function Mentions({ text }: { text: string }) {
  return <>{mentionParts(text).map((part, i) => (part.kind ? <span key={i} className="mention">{part.text}</span> : <Fragment key={i}>{part.text}</Fragment>))}</>;
}

function TurnLine({ item }: { item: Extract<Item, { kind: "turn" }> }) {
  const parts = [item.durationMs != null ? formatDuration(item.durationMs) : "", item.outputTokens ? `${formatTokens(item.outputTokens)} tokens` : ""].filter(Boolean);
  return <div className="turn"><i aria-hidden="true" />{parts.join(" · ")}</div>;
}

/** 子任务记录里的群聊：没有后台任务、请示，只看工具结果。 */
const NO_TASKS: Pick<Thread, "tasks" | "asks" | "phase"> = { tasks: new Map(), asks: new Map(), phase: "idle" };

/** 只读的对话（后台子代理的记录）：没有审批、重试这些操作；有别家参与时同样按群聊显示。 */
export function TranscriptView({ items, cwd }: { items: Item[]; cwd?: string }) {
  if (isGroupThread(items)) {
    const entries = groupEntries(items.map((item) => ({ kind: "item", item })), { thread: { ...NO_TASKS, items } });
    return (
      <>
        {entries.map((e) => e.kind === "block" ? (
          <Fragment key={e.key}>{e.head ? <ClaudeHead /> : null}<TranscriptItems items={e.block.kind === "item" ? [e.block.item] : e.block.tools} cwd={cwd} /></Fragment>
        ) : e.kind === "process" ? (
          <Fragment key={e.key}>
            {e.head ? <ClaudeHead /> : null}
            <ProcessLine entry={e} cwd={cwd} renderPart={(part) => (part.kind === "call" ? <GroupCall key={part.key} entry={part} /> : <TranscriptItems key={part.key} items={part.block.kind === "item" ? [part.block.item] : part.block.tools} cwd={cwd} />)} />
          </Fragment>
        ) : <GroupRow key={e.key} entry={e} />)}
      </>
    );
  }
  return <TranscriptItems items={items} cwd={cwd} />;
}

function TranscriptItems({ items, cwd }: { items: Item[]; cwd?: string }) {
  return (
    <>
      {items.map((item) => {
        switch (item.kind) {
          case "user":
            return <UserBubble key={item.id} item={item} />;
          case "text":
            return <Markdown key={item.id} text={item.text} />;
          case "thinking":
            return <Step key={item.id} icon="think" label="思考过程"><div className="body">{item.text}</div></Step>;
          case "progress":
            return <ProgressNote key={item.id} text={item.text} />;
          case "remind":
            return <Reminder key={item.id} item={item} />;
          case "tool":
            return <Tool key={item.id} tool={item} cwd={cwd} />;
          case "interrupted":
            return <div key={item.id} className="stopped">已中断</div>;
          case "notice":
            return <div key={item.id} className="stopped local-note">{item.text}</div>;
          case "error":
            return <ErrorBox key={item.id} title="出错了" text={item.text} />;
          default:
            return null;
        }
      })}
    </>
  );
}

/** 收起的过程下面排着的图（读过的图片，同“用了 N 个工具”那一行收着时）。 */
function processPeek(parts: ProcessPart[], session: string) {
  const tools = parts.flatMap((p) => (p.kind === "call" ? [] : p.block.kind === "tools" ? p.block.tools : p.block.item.kind === "tool" ? [p.block.item] : []));
  const images = tools.flatMap((tool) => (tool.blocked ? [] : toolItems(tool, session)));
  return images.length ? <ImageStrip items={images} className="peek" /> : undefined;
}

/** 群聊里别家的一条（回答、结论、请示），或改好了智能体的一项。 */
function GroupRow({ entry, store }: { entry: Extract<GroupEntry, { kind: "answer" | "result" | "request" | "change" }>; store?: Store }) {
  switch (entry.kind) {
    case "change":
      return <ChangeLine entry={entry} />;
    case "answer":
      return <AgentAnswer entry={entry} />;
    case "result":
      return <AgentResult entry={entry} />;
    case "request":
      return <AgentRequest entry={entry} store={store} />;
  }
}

const readers = new WeakMap<Store, (path: string) => void>();
/** 每个 store 一个读后台输出的函数，那一行的 memo 才不会每次都当成变了。 */
function readerOf(store: Store): (path: string) => void {
  let read = readers.get(store);
  if (!read) {
    read = (path) => store.readExecOutput(path);
    readers.set(store, read);
  }
  return read;
}

/** 群聊里有在跑的派活、讨论时，每隔这么久读一次待批准（请示卡片）。 */
const APPROVALS_REFRESH = 3000;

/** 左边缘按轮次导航：每条用户消息一道短横线，当前轮加粗，点击跳过去。 */
function TurnNav({ turns, current, onJump }: { turns: { id: string; text: string }[]; current: number; onJump: (id: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  // 轮次多时导航自己会滚动，让当前轮保持可见。不用 scrollIntoView，它会连带滚动外层容器。
  useEffect(() => {
    const nav = ref.current;
    const el = nav?.children[current] as HTMLElement | undefined;
    if (!nav || !el) return;
    if (el.offsetTop < nav.scrollTop) nav.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = el.offsetTop + el.offsetHeight - nav.clientHeight;
  }, [current, turns.length]);
  if (turns.length < 2 || isTouch) return null;
  return (
    <nav className="turn-nav" aria-label="按轮次跳转" ref={ref}>
      {turns.map((turn, i) => {
        const first = turn.text.split("\n")[0];
        return (
          <button
            key={turn.id}
            type="button"
            className={i === current ? "on" : undefined}
            title={first.length > 80 ? `${first.slice(0, 80)}…` : first}
            aria-current={i === current ? "true" : undefined}
            onClick={() => onJump(turn.id)}
          />
        );
      })}
    </nav>
  );
}

/** 打开会话时画最后这么多轮，往上翻到顶每次再补这么多。 */
const VISIBLE_TURNS = 20;

export function ThreadView({ store, session }: { store: Store; session: Session }) {
  const ref = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  // 每个会话一个实例（App 里按会话 ID 设 key），回到会话时从底部开始。
  const pinned = useRef(true);
  const lastTop = useRef(0);
  // 最近一次用户滚动操作的时间，和是否正按住滚动条。只有用户在滚时，往上才算离开底部。
  const intent = useRef(0);
  const dragging = useRef(false);
  // 导航跳转的平滑滚动进行中（截止时间）：头几帧离底仍不到 40px，不能据此重新贴底再拉回去。
  const jumping = useRef(0);
  const markIntent = () => { intent.current = performance.now(); jumping.current = 0; };
  // 离开底部时显示“回到底部”按钮。只在 onScroll 里更新，值不变时 React 不重画。
  const [away, setAway] = useState(false);
  const backToBottom = () => {
    const el = ref.current;
    if (!el) return;
    pinned.current = true;
    syncAnchor();
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  const frame = useRef(0);
  // 渲染后只登记一次 rAF，在帧内统一先读后写，避免布局抖动（布局效果里读 scrollHeight 会强制排版）。
  // 尺寸变化不走这里，在 ResizeObserver 回调里就地拉回（见下）。
  const toBottom = useRef(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const element = ref.current;
      if (element && pinned.current) element.scrollTop = element.scrollHeight;
    });
  }).current;
  const syncAnchor = () => {
    if (ref.current) ref.current.style.overflowAnchor = pinned.current ? "none" : "";
  };
  // 自己刚发出的消息（新出现的“发送中”）总是回到底部，不管之前翻到了哪里。
  const sent = useRef<string | undefined>(undefined);
  let lastSending: string | undefined;
  for (const item of session.thread.items) if (item.kind === "user" && item.state === "sending") lastSending = item.id;
  // 用户往上翻时不打扰，在底部时跟随新内容。
  // 贴底时关掉滚动锚定：满 20 轮后每来一轮会裁掉最上面一轮，锚定会把 scrollTop 减掉那一轮的高度，
  // 下一帧 onScroll 先于 rAF 运行，看到 scrollTop 变小就误判成往上翻、取消贴底。离开底部后再打开，
  // 阅读时补内容、裁内容不跳。要在布局效果里设，赶在输入框读 scrollHeight 强制排版之前。
  useLayoutEffect(() => {
    if (lastSending && lastSending !== sent.current) pinned.current = true;
    sent.current = lastSending ?? sent.current;
    syncAnchor();
    toBottom();
  });
  // 长消息用了 content-visibility，渲染后高度才准，高度变了要再贴一次底；
  // 输入框变高、排队消息出现时消息区变矮，也要再贴一次。尺寸变化的回调在排版之后、绘制之前，就地拉回底部：
  // 等下一帧的 rAF 会先画出一帧被撑开、没贴底的样子（展开一组工具时内容往下一闪再回来）。
  useEffect(() => {
    if (!column.current || !ref.current) return;
    const observer = new ResizeObserver(() => {
      const element = ref.current;
      if (element && pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(column.current);
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [toBottom]);
  const thread = session.thread;
  const turns = thread.items.flatMap((item) => (item.kind === "user" ? [{ id: item.id, text: item.text || (item.images?.length ? "[截图]" : "") }] : []));
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const [current, setCurrent] = useState(-1);
  const navFrame = useRef(0);
  // 当前轮：顶部 30% 以内最后一条用户消息；贴底时是最后一轮。
  const syncCurrent = () => {
    if (navFrame.current) return;
    navFrame.current = requestAnimationFrame(() => {
      navFrame.current = 0;
      const el = ref.current;
      if (!el || !column.current) return;
      const marks = column.current.querySelectorAll<HTMLElement>(".user[data-turn]");
      const line = el.getBoundingClientRect().top + el.clientHeight * 0.3;
      let index = pinned.current ? marks.length - 1 : 0;
      if (!pinned.current) marks.forEach((mark, i) => { if (mark.getBoundingClientRect().top <= line) index = i; });
      // 前面可能有没画出来的轮次，按 ID 换算成在全部轮次里的位置。
      const id = marks[index]?.dataset.turn;
      setCurrent(id ? turnsRef.current.findIndex((t) => t.id === id) : -1);
    });
  };
  useEffect(syncCurrent, [turns.length]);
  useEffect(() => () => cancelAnimationFrame(navFrame.current), []);
  // 长会话只画最后几轮，往上翻到顶再补更早的，打开会话时不用一次画完。
  const [shown, setShown] = useState(VISIBLE_TURNS);
  const hidden = Math.max(0, turns.length - shown);
  const cut = hidden ? thread.items.findIndex((item) => item.kind === "user" && item.id === turns[hidden].id) : 0;
  const items = cut > 0 ? thread.items.slice(cut) : thread.items;
  // 补上更早的内容后保持当前看到的位置不跳。
  const anchor = useRef<number | null>(null);
  const showMore = () => {
    if (!hidden || anchor.current != null) return;
    anchor.current = ref.current ? ref.current.scrollHeight - ref.current.scrollTop : null;
    setShown((n) => n + VISIBLE_TURNS);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (anchor.current == null || !el) return;
    el.scrollTop = el.scrollHeight - anchor.current;
    lastTop.current = el.scrollTop;
    anchor.current = null;
  }, [shown]);
  /** 跳到轮次 `id`；给了 `selector` 时跳到这一轮里的那个位置（「图片」窗格的定位），并闪一下。 */
  const jump = (id: string, selector?: string) => {
    const mark = column.current?.querySelector<HTMLElement>(selector ?? `.user[data-turn="${CSS.escape(id)}"]`);
    const el = ref.current;
    if (!mark && el && turns.some((t) => t.id === id)) {
      // 跳到还没画出来的轮次：先全部画出来，下一帧再跳。
      setShown(turns.length);
      requestAnimationFrame(() => requestAnimationFrame(() => jump(id, selector)));
      return;
    }
    if (!mark || !el) return;
    if (selector) {
      mark.classList.remove("located");
      void mark.offsetWidth;
      mark.classList.add("located");
    }
    pinned.current = false;
    syncAnchor();
    // scrollend 结束跳转；不支持它或根本没滚动时靠截止时间兜底。
    jumping.current = performance.now() + 1500;
    el.addEventListener("scrollend", () => { jumping.current = 0; }, { once: true });
    el.scrollTo({ top: el.scrollTop + mark.getBoundingClientRect().top - el.getBoundingClientRect().top - 16, behavior: "smooth" });
  };
  // 「图片」窗格的定位。jump 每次渲染都是新的（要用最新的轮次），所以每次重新挂。
  useEffect(() => {
    const onLocate = (event: Event) => {
      const detail = (event as CustomEvent<LocateDetail>).detail;
      if (detail.session === session.id) jump(detail.turn, detail.selector);
    };
    addEventListener(LOCATE_EVENT, onLocate);
    return () => removeEventListener(LOCATE_EVENT, onLocate);
  });
  // 详细档：工具逐条显示，不合并。
  const blocks: RenderBlock[] = store.verbose ? items.map((item) => ({ kind: "item", item })) : groupTools(items);
  const activeIn = (tools: ToolItem[]) => (thread.phase === "tool" && thread.activeTool ? tools.find((t) => t.id === thread.activeTool) : undefined);
  // 有别家参与（整个对话里有一次派活或讨论）、智能体的专属对话，按群聊显示（`groupChat.ts`）。
  const own = !!ownChatOf(session.id);
  const group = own || isGroupThread(thread.items);
  const entries = group
    ? groupEntries(blocks, { thread, output: (path) => store.execOutputs.get(path)?.text ?? undefined, approvals: store.agents.approvalsOf(session.id), seen: store.agents.seen, quiet: own && !store.verbose })
    : null;
  const live = !!entries?.some((e) => e.kind === "process" && e.parts.some((p) => p.kind === "call" && isLive(p.state)));
  // 请示卡片：打开群聊时读一次待批准，有在跑的派活、讨论时定时再读。
  useEffect(() => {
    if (!group) return;
    store.agents.readApprovals();
    if (!live) return;
    const timer = setInterval(() => { if (pageVisible()) store.agents.readApprovals(); }, APPROVALS_REFRESH);
    return () => clearInterval(timer);
  }, [group, live, store, session.id]);
  // 收起的过程点开后：工具一个个列出来（同“用了 N 个工具”展开后的样子），派活、讨论那一行，别的照原样。
  const renderPart = (part: ProcessPart) => part.kind === "call" ? (
    <GroupCall key={part.key} entry={part} output={part.state.outputPath ? store.execOutputs.get(part.state.outputPath) : undefined} read={readerOf(store)} />
  ) : part.block.kind === "tools" ? (
    <Fragment key={part.key}>{part.block.tools.map((tool) => <Tool key={tool.id} tool={tool} cwd={session.cwd} session={session.id} />)}</Fragment>
  ) : renderBlock(part.block);
  const renderBlock = (block: RenderBlock) => block.kind === "tools" ? (
    <ToolGroup key={block.id} tools={block.tools} cwd={session.cwd} active={activeIn(block.tools)} session={session.id} />
  ) : (
    <ItemView
      key={block.item.id}
      item={block.item}
      store={store}
      session={session}
      askSent={block.item.kind === "ask" ? askKey(session.thread.asks.get(block.item.requestId), session.syncing) : undefined}
    />
  );
  return (
    <div className="stream-wrap">
      <TurnNav turns={turns} current={current < 0 ? turns.length - 1 : current} onJump={jump} />
      <section
        className="stream"
        aria-label="消息流"
        ref={ref}
        onWheel={markIntent}
        onTouchStart={markIntent}
        onTouchMove={markIntent}
        onKeyDown={markIntent}
        onPointerDown={(event) => {
          markIntent();
          // 拖滚动条时不再有指针事件传进来，按住期间都算用户在滚。
          if (event.target !== event.currentTarget) return;
          dragging.current = true;
          addEventListener("pointerup", () => { dragging.current = false; }, { once: true });
        }}
        onScroll={(event) => {
          const el = event.currentTarget;
          // 只有真的往上滚才算离开底部。内容变高也会让“离底距离”变大，不能据此判断。
          // 排版也会让 scrollTop 变小（滚动锚定、裁掉最上面一轮、新消息先按 40px 占位时区域临时变矮被压回），
          // 所以还要求刚有用户操作。
          const byUser = dragging.current || performance.now() - intent.current < 300;
          if (performance.now() < jumping.current) pinned.current = false;
          else if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) pinned.current = true;
          else if (byUser && el.scrollTop < lastTop.current - 1) pinned.current = false;
          // 贴底时被排版挤离底部（尺寸没净变化，ResizeObserver 不会触发）：拉回去。
          else if (!byUser && pinned.current) toBottom();
          lastTop.current = el.scrollTop;
          syncAnchor();
          setAway(!pinned.current);
          if (el.scrollTop < 300 && !pinned.current) showMore();
          syncCurrent();
        }}
      >
        <div className="column" ref={column}>
          {hidden ? <button type="button" className="show-earlier" onClick={showMore}>显示更早的 {hidden} 轮</button> : null}
          {entries ? entries.map((e) => e.kind === "block" ? (
            <Fragment key={e.key}>{e.head ? <ClaudeHead /> : null}{renderBlock(e.block)}</Fragment>
          ) : e.kind === "process" ? (
            <Fragment key={e.key}>
              {e.head ? <ClaudeHead /> : null}
              <ProcessLine entry={e} cwd={session.cwd} peek={processPeek(e.parts, session.id)} read={readerOf(store)} renderPart={renderPart} />
            </Fragment>
          ) : (
            <GroupRow key={e.key} entry={e} store={store} />
          )) : blocks.map(renderBlock)}
        </div>
      </section>
      {away ? (
        <button type="button" className="to-bottom" aria-label="回到底部" title="回到底部" onClick={backToBottom}>
          <Icon name="arrowDown" size={16} />
        </button>
      ) : null}
    </div>
  );
}
