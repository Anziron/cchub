import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ownActivity, ownChatOf } from "./agentPage.ts";
import { REPLY_PREFIX } from "./answers.ts";
import { commandInput, handleCommandMenuKey } from "./commandMenu.ts";
import { CommandMenu, ModelMenu } from "./Dialogs.tsx";
import { CollabMenu } from "./CollabMenu.tsx";
import { pendingText } from "./groupChat.ts";
import { useMentionMenu } from "./MentionMenu.tsx";
import { Dropdown, Elapsed, formatTokens, MenuItem, Meter, sessionStatus } from "./Common.tsx";
import { navigateHistory, threadHistory, type HistoryState } from "./history.ts";
import { Icon } from "./Icon.tsx";
import { PastedChips } from "./ImageViews.tsx";
import { clipboardImages, prepareImage, type PastedImage } from "./images.ts";
import { firstAsk, isResumeCommand, matchCommands, newThread, runningTasks, turnTokens, type MessageImage, type SlashCommand } from "./model.ts";
import { describeCwd, mentionText, type DropRef } from "./paths.ts";
import { isAndroid, isTouch, onFileDrop, ownsChatInput, pageVisible } from "./platform.ts";
import { NEW_DRAFT } from "./nav.ts";
import { deviceList, SERVER_GROUP } from "./sidebar.ts";
import { recordSentHistory, sentHistory } from "./storage.ts";
import type { Session, Store } from "./store.ts";
import { projectsOn } from "./workspaces.ts";

const INTERRUPT_TIMEOUT_MS = 5000;

/** 输入框上方的一行状态：正在做什么、用时、后台任务入口。 */
function Activity({ store, session, onTasks }: { store: Store; session: Session; onTasks: () => void }) {
  const thread = session.thread;
  const ask = firstAsk(thread);
  const busy = !ask && thread.phase !== "idle";
  const background = runningTasks(thread).length;
  // 用时由 Elapsed 自己刷新；这里只在中断等待时每秒检查是否超时。
  const waitingStop = busy && thread.interruptAt != null;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!waitingStop) return;
    const timer = setInterval(() => pageVisible() && setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingStop]);

  // 同步中显示的状态可能是旧的（卡片已在别处回答、这一轮早结束了）：只说在同步。
  // 很快追上时不显示（样式里延迟淡入），不然打开每个会话都闪一下。
  if (session.syncing) {
    return (
      <div className="activity syncing" role="status">
        <span className="pulse" />
        <span className="activity-text">正在同步会话</span>
      </div>
    );
  }

  const own = ownChatOf(session.id);
  // 一轮结束了，后台还有命令在等你做完（Claude 提醒过）：照样说在等你。
  const reminded = !ask && thread.reminder !== undefined;
  let text = (busy && own && ownActivity(thread, own)) || (busy || ask || reminded ? sessionStatus(session) : "");
  if (!text && background) text = `这一轮已结束，后台还有 ${background} 个任务在运行`;
  else if (!text && !session.running) text = "进程已结束，发消息时自动恢复";

  const interruptAt = busy ? thread.interruptAt : undefined;
  const unresponsive = interruptAt != null && now - interruptAt >= INTERRUPT_TIMEOUT_MS;
  if (interruptAt != null) text = unresponsive ? "进程没有响应，可以结束会话" : "正在中断…";

  // 群聊里有等你点的请示（别家在服务器上干活、拿不准的事）：先说它，和 Claude 的提醒一样醒目。
  const request = interruptAt == null ? pendingText(store.agents.approvalsOf(session.id)) : null;
  if (request) text = request;

  const live = busy || background > 0;
  const hasTasks = [...thread.tasks.values()].some((task) => task.backgrounded);
  if (!text && !hasTasks) return <div className="activity empty" />;
  // Claude 发了提醒、在等你动手：这一行用强调色，和卡片一样不能漏看。
  const remind = !!request || (reminded && interruptAt == null);
  return (
    <div className={remind ? "activity remind" : "activity"}>
      {ask || live ? <span className="pulse" style={ask ? { animation: "none" } : undefined} /> : null}
      <span className="activity-text">{text}</span>
      {busy && thread.turnStartedAt ? <time>· <Elapsed since={thread.turnStartedAt} /></time> : null}
      {busy && turnTokens(thread) ? <span className="activity-tokens" title="这一轮的输出 token（含思考和子任务），生成中的部分是估算">· ↓ {formatTokens(turnTokens(thread))} tokens</span> : null}
      <span className="activity-right">
        {hasTasks ? <button onClick={onTasks}><Icon name="tasks" size={13} />后台任务{background ? ` ${background}` : ""}</button> : null}
        {unresponsive ? <button onClick={() => store.askStop(session)}>结束会话</button> : null}
        {busy && interruptAt == null && isTouch ? <span className="esc" role="button" onClick={() => store.interrupt(session)}>中断</span> : null}
      </span>
    </div>
  );
}

/** 输入框的 `/` 菜单：和 CLI 一样，输入 `/` 就列命令，列表直接来自 CLI。 */
function useCommandMenu(commands: SlashCommand[], text: string, setText: (text: string) => void) {
  const [index, setIndex] = useState(0);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const matches = closedFor === text ? [] : matchCommands(commands, text);
  const selected = Math.min(index, Math.max(0, matches.length - 1));
  useEffect(() => setIndex(0), [text]);
  const choose = (command: SlashCommand) => setText(commandInput(command));
  const onKeyDown = (event: ReactKeyboardEvent) => handleCommandMenuKey(event, matches, selected, { select: setIndex, choose, close: () => setClosedFor(text) });
  const menu = matches.length ? <CommandMenu commands={matches} selected={selected} onChoose={choose} /> : null;
  return { menu, onKeyDown, setClosedFor };
}

/**
 * 权限模式沿用服务器上 claude 的设置，平时不显示（左下角是「协同」，用户 12-12 定）；
 * 只有“跳过权限”时在发送键左边提醒：所有操作都不经你批准，也不会弹审批卡片。
 */
function PermissionWarn({ mode }: { mode?: string }) {
  if (mode !== "bypassPermissions") return null;
  return (
    <span className="mode warn" title="服务器上的 claude 设成了跳过权限：所有操作都不经你批准，也不会弹出审批卡片">
      <Icon name="shield" size={13} />跳过权限
    </span>
  );
}

/** 上下文环：进度就是这个会话的上下文占用，点开看已用 / 上限。额度在侧栏和“使用情况”里。 */
function ContextRing({ session }: { session: Session }) {
  const context = session.thread.context;
  const value = context?.max ? context.used / context.max : null;
  const r = 6.5;
  const length = 2 * Math.PI * r;
  const high = value != null && value >= 0.8;
  return (
    <Dropdown
      className="usage"
      label="上下文"
      button={
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={r} className="ring-bg" />
          <circle cx="9" cy="9" r={r} className={`ring-fg${high ? " high" : ""}`} strokeDasharray={`${length * (value ?? 0)} ${length}`} transform="rotate(-90 9 9)" />
        </svg>
      }
      menuClass="usage-card"
    >
      {() => (
        <>
          <div className="menu-title">上下文</div>
          <div className="stat-row" title="接近上限时可以发 /compact 压缩">
            <span>已用</span>
            <Meter value={value} />
            <span className="num">{context ? `${formatTokens(context.used)}${context.max ? ` / ${formatTokens(context.max)}` : ""}` : "—"}</span>
          </div>
          {value != null ? <p className="menu-foot">{`${Math.round(value * 100)}%，接近上限时可以发 /compact 压缩`}</p> : null}
        </>
      )}
    </Dropdown>
  );
}

function Box({ children, menu, onSubmit }: { children: ReactNode; menu: ReactNode; onSubmit: () => void }) {
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {menu}
      {children}
    </form>
  );
}

/**
 * 改输入框的高度去量文字时先锁住外框：否则这一瞬间消息区变高，贴底的 scrollTop 被浏览器夹小，
 * 恢复高度后总尺寸没变、ResizeObserver 不触发，消息区就停在离底几十像素处，每次按键跳一下。
 */
function withBoxLocked<T>(el: HTMLTextAreaElement, run: () => T): T {
  const box = el.parentElement;
  if (box) box.style.height = `${box.offsetHeight}px`;
  const result = run();
  if (box) box.style.height = "";
  return result;
}

/** 框里的字只占一行（自动折行也算多行）。最小高度会盖住真实的行数，量的时候先去掉。 */
function oneLine(el: HTMLTextAreaElement): boolean {
  if (el.value.includes("\n")) return false;
  const { height } = el.style;
  return withBoxLocked(el, () => {
    Object.assign(el.style, { height: "0", minHeight: "0", overflow: "hidden" });
    const one = el.scrollHeight < 2 * parseFloat(getComputedStyle(el).lineHeight);
    Object.assign(el.style, { height, minHeight: "", overflow: "" });
    return one;
  });
}

/** 输入框的文字、拖进来的文件、粘贴的截图和拖放高亮。`key` 是草稿键（会话 ID 或新会话）。 */
function useInput(store: Store, key: string, cwd: string | undefined, readHistory: () => string[]) {
  const [text, setTextState] = useState(() => store.draft(key));
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HistoryState | null>(null);
  const moveCaret = useRef(false);
  const setText = (next: string) => {
    setTextState(next);
    store.setDraft(key, next);
  };
  const setTextAtEnd = (next: string) => {
    if (next === text) {
      ref.current?.setSelectionRange(next.length, next.length);
      return;
    }
    moveCaret.current = true;
    setText(next);
  };
  // 先等 React 写入新值，避免光标位置被旧值的长度截断。
  useLayoutEffect(() => {
    if (!moveCaret.current) return;
    moveCaret.current = false;
    ref.current?.setSelectionRange(text.length, text.length);
  }, [text]);
  const resetHistory = () => { history.current = null; };
  const onHistoryKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>, closeMenuFor: (text: string) => void) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const el = event.currentTarget;
    const result = navigateHistory(event.key === "ArrowUp" ? readHistory() : [], history.current, {
      key: event.key, text: el.value, selectionStart: el.selectionStart, selectionEnd: el.selectionEnd, oneLine: () => oneLine(el),
      shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing,
    });
    if (!result) return;
    event.preventDefault();
    history.current = result.state;
    if (result.text !== undefined) {
      // 翻到 / 命令时不弹菜单，否则下一次方向键会被菜单接走。
      closeMenuFor(result.text);
      setTextAtEnd(result.text);
    }
    return true;
  };
  // 排队的消息被放回输入框时重读草稿。
  useEffect(() => setTextState(store.draft(key)), [store.draftRev, key, store]);
  useEffect(() => onFileDrop({
    accepts: (target) => !ref.current?.disabled && ownsChatInput(key, store.selected, target),
    hover: setHover,
    drop: (paths) => {
      store.dropFiles(key, paths, cwd);
      ref.current?.focus();
    },
  }), [store, key, cwd]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    withBoxLocked(el, () => {
      el.style.height = "";
      // 矮窗口里不能把消息挤没：最多占窗口高度的 35%。
      el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_HEIGHT, Math.max(68, innerHeight * 0.35))}px`;
    });
  }, [text]);
  const files = store.files(key);
  const images = store.images(key);
  /** 剪贴板里有截图就加到输入框上方；带文字的照常粘贴文字。 */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const found = clipboardImages(event.clipboardData);
    if (!found.length) return;
    event.preventDefault();
    void Promise.allSettled(found.map(prepareImage)).then((results) => {
      store.addImages(key, results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
      if (results.some((r) => r.status === "rejected")) store.notify("有截图读不出来，没有加上");
    });
  };
  /** 取走文字、文件和截图，拼成要发的消息。 */
  const take = () => {
    const paths = store.takeFiles(key).map((f) => f.path);
    const message = mentionText(paths, text);
    const images = store.takeImages(key);
    resetHistory();
    if (images.length || !isResumeCommand(message)) recordSentHistory(text);
    setText("");
    return { text: message, images };
  };
  return { text, setText, setTextAtEnd, resetHistory, onHistoryKeyDown, ref, hover, files, images, onPaste, take, hasContent: !!text.trim() || files.length > 0 || images.length > 0 };
}

const MAX_INPUT_HEIGHT = 220;

/** 拖进来的文件，显示成小标签；项目外的先挂载所在目录（变淡），挂不上才标黄。粘贴的截图显示成缩略图，排在后面。 */
function FileChips({ store, draftKey, files, images }: { store: Store; draftKey: string; files: DropRef[]; images: PastedImage[] }) {
  if (!files.length && !images.length) return null;
  return (
    <div className="file-chips">
      {files.map((file) => (
        <span
          key={file.path}
          className={`file-chip${file.pending ? " pending" : file.reachable ? "" : " far"}`}
          title={file.reachable ? file.path : file.pending ? `${file.path}\n正在挂载所在目录…` : `${file.path}\n服务器读不到这个文件${file.error ? `：${file.error}` : ""}`}
        >
          <Icon name={file.reachable || file.pending ? "file" : "alert"} size={12} />
          <span>{lastSegment(file.path)}</span>
          <button type="button" aria-label="移除" onClick={() => store.removeFile(draftKey, file.path)}><Icon name="close" size={11} /></button>
        </span>
      ))}
      <PastedChips images={images} onRemove={(id) => store.removeImage(draftKey, id)} />
    </div>
  );
}

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * 一轮进行中发的消息。等结束的可以改或删；插入的在 Claude 接收之前（下一个工具结果之前）可以撤回，
 * 撤回要等 CLI 回复，来不及时标成“已交给 Claude”。
 */
function QueueList({ store, session, onEdit }: { store: Store; session: Session; onEdit: (text: string) => void }) {
  if (!session.queue.length) return null;
  const actions = (q: Session["queue"][number]) => {
    if (q.mode === "wait") {
      return (
        <span className="queue-actions">
          <button type="button" title="放回输入框修改" aria-label="修改" onClick={() => onEdit(store.unqueue(session, q.id))}><Icon name="edit" size={13} /></button>
          <button type="button" title="删除" aria-label="删除" onClick={() => store.unqueue(session, q.id)}><Icon name="close" size={13} /></button>
        </span>
      );
    }
    if (q.late) return <span className="queue-state" title="Claude 已经接收，撤回不了">已交给 Claude</span>;
    if (q.cancelling) return <span className="queue-state">撤回中…</span>;
    return (
      <span className="queue-actions">
        <button type="button" title="撤回并放回输入框修改（Claude 接收之前有效）" aria-label="撤回并修改" onClick={() => store.cancelInsert(session, q.id, true)}><Icon name="edit" size={13} /></button>
        <button type="button" title="撤回（Claude 接收之前有效）" aria-label="撤回" onClick={() => store.cancelInsert(session, q.id, false)}><Icon name="close" size={13} /></button>
      </span>
    );
  };
  return (
    <ul className="queue">
      {session.queue.map((q) => (
        <li key={q.id} className={q.mode}>
          <span className="queue-tag">{q.mode === "insert" ? (q.delivered ? "已送达" : "待插入") : "等结束"}</span>
          <span className="queue-text" title={q.text}>{q.images?.length ? `[截图 ×${q.images.length}] ` : ""}{q.text}</span>
          {actions(q)}
        </li>
      ))}
    </ul>
  );
}

/** 还没开始的对话（新的侧边对话、智能体的专属对话）：草稿记在哪、能不能发、第一句怎么发。 */
export interface Start {
  key: string;
  blocked?: boolean;
  send(text: string, images: MessageImage[], model?: string, effort?: string | null): void;
}

/** `start`：对话还没开始，`session` 只是借来看工作区、模型和命令的。`hint`：空闲时输入框里的灰字；`tips`：紧挨着放在输入框上面的。 */
export function Composer({ store, session, start, hint, tips, onTasks }: { store: Store; session: Session; start?: Start; hint?: string; tips?: ReactNode; onTasks?: () => void }) {
  const [empty] = useState(newThread);
  const [model, chooseModel] = useState<string>();
  const [effort, chooseEffort] = useState<string | null>();
  const thread = start ? empty : session.thread;
  const draftKey = start?.key ?? session.id;
  // 智能体的专属对话：「协同」由服务器固定成只用它，模型也定好了，输入框里只剩文字和发送。
  const own = !!ownChatOf(session.id);
  const disabled = start ? !!start.blocked : !!session.parent && !session.running && (!session.attached || session.syncing);
  const input = useInput(store, draftKey, session.cwd, start ? sentHistory : () => threadHistory(thread));
  const { text, setText, ref } = input;
  const busy = thread.phase !== "idle" && !firstAsk(thread);
  /** 空闲时直接发；一轮进行中按 `mode` 排队（回车等结束，Ctrl+Enter 插入）。 */
  const send = (mode: "wait" | "insert" = "wait") => {
    if (disabled || !input.hasContent) return;
    // 有卡片等回复时，输入框里的话直接当卡片的回复（`/` 命令和带文件的消息照旧当普通消息发）。
    // 同步中的卡片可能早就回答过了，照常当普通消息发。
    const ask = session.syncing ? undefined : firstAsk(thread);
    if (ask && text.trim() && !text.trimStart().startsWith("/") && !input.files.length && !input.images.length) {
      input.resetHistory();
      recordSentHistory(text);
      setText("");
      store.deny(session, ask, `${REPLY_PREFIX}${text}`, text.trim());
      return;
    }
    const full = input.take();
    if (start && !full.images.length && isResumeCommand(full.text)) store.openResume();
    else if (start) start.send(full.text, full.images, model, effort);
    else if (busy) store.enqueue(session, full.text, mode, full.images);
    else store.sendText(session, full.text, full.images);
  };
  const commands = useCommandMenu(store.commandsFor(session), text, input.setTextAtEnd);
  const mention = useMentionMenu(store, text, setText, ref);
  // 修改排队的消息：放回输入框，接在已有文字后面。
  const edit = (queued: string) => {
    setText(text.trim() ? `${text.trimEnd()}\n\n${queued}` : queued);
    ref.current?.focus();
  };
  // 有卡片等决定时不抢焦点，回车和 Esc 留给卡片。
  useEffect(() => {
    // 触屏上聚焦会弹出键盘，挡住内容。
    if (isTouch || firstAsk(thread)) return;
    const focused = document.activeElement?.closest<HTMLElement>("[data-chat-session]");
    if (!focused || focused.dataset.chatSession === draftKey) ref.current?.focus();
  }, [session, ref, draftKey, thread]);
  useEffect(() => {
    if (!busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && ownsChatInput(draftKey, store.selected)) store.interrupt(session);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [busy, store, session, draftKey]);
  return (
    <footer className="dock">
      {start ? null : <Activity store={store} session={session} onTasks={onTasks ?? (() => store.togglePane("tasks"))} />}
      {tips}
      <Box menu={mention.menu ?? commands.menu} onSubmit={() => send()}>
        {start ? null : <QueueList store={store} session={session} onEdit={edit} />}
        <div className={`box${input.hover ? " drop" : ""}`}>
          <FileChips store={store} draftKey={draftKey} files={input.files} images={input.images} />
          <textarea
            ref={ref}
            rows={1}
            aria-label={start || session.parent || own ? "侧边对话输入框" : "输入消息"}
            disabled={disabled}
            onPaste={input.onPaste}
            placeholder={firstAsk(thread) && !session.syncing ? "回复上面的问题…" : busy ? (isTouch || own ? "补充内容，这一轮结束后发送" : "补充内容：Enter 等这一轮结束后发送，Ctrl+Enter 插入这一轮") : hint ?? "继续补充，输入 / 查看命令，可以拖入文件或粘贴截图"}
            value={text}
            onChange={(event) => { commands.setClosedFor(null); setText(event.target.value); mention.track(event.target); }}
            onSelect={(event) => mention.track(event.currentTarget)}
            onFocus={(event) => mention.track(event.currentTarget)}
            onBlur={() => mention.track(null)}
            onKeyDown={(event) => {
              if (mention.onKeyDown(event) || commands.onKeyDown(event) || input.onHistoryKeyDown(event, commands.setClosedFor)) return;
              if (!isTouch && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send(event.ctrlKey || event.metaKey ? "insert" : "wait");
              }
            }}
          />
          <div className="tools">
            {own || store.agents.absent ? null : <CollabMenu key={draftKey} store={store} draftKey={draftKey} cwd={session.cwd} />}
            <span className="grow" />
            {own ? null : (
              <ModelMenu
                models={store.models}
                model={start ? model ?? session.thread.model : thread.model}
                nextModel={!!thread.nextModel}
                effort={start ? (effort === undefined ? session.thread.effort : effort ?? undefined) : thread.effort}
                defaultModel={store.defaultModel}
                defaultEffort={store.defaultEffort}
                onOpen={() => store.refreshModels(session)}
                onChange={(value) => start ? chooseModel(value) : store.setModel(session, value)}
                onEffort={(value) => start ? chooseEffort(value ?? null) : store.setEffort(session, value)}
                onDefaults={(change) => store.setDefaults(change)}
              />
            )}
            {start || own ? null : <ContextRing session={session} />}
            <PermissionWarn mode={thread.permissionMode} />
            {busy && !input.hasContent ? (
              <button type="button" className="send stop" aria-label="中断" title="中断（Esc）" onClick={() => store.interrupt(session)}><Icon name="stop" size={14} /></button>
            ) : busy ? (
              <>
                <button type="button" className="send insert" aria-label="插入这一轮" title="插入这一轮：在下一个工具调用之后交给它（Ctrl+Enter）" onClick={() => send("insert")}>插入</button>
                <button className="send ready" aria-label="排队" title="等这一轮结束后发送（Enter）"><Icon name="enter" size={15} /></button>
              </>
            ) : (
              <button className={`send${input.hasContent ? " ready" : ""}`} aria-label="发送" disabled={disabled} title="发送（Enter）"><Icon name="enter" size={15} /></button>
            )}
          </div>
        </div>
      </Box>
    </footer>
  );
}

/**
 * 新会话页的问候语：按时间段的问候 + 随机一句，每次打开新会话页换一句，不和上一次重复。
 * 改了这里的字要重新生成问候语字体子集（见 AGENTS.md），不然新字会退回系统宋体。
 */
const HELLOS: [from: number, to: number, words: string[]][] = [
  [5, 12, ["早上好！", "早安！"]],
  [12, 18, ["下午好！", "午安！"]],
  [18, 23, ["晚上好！", "晚上好呀，"]],
];
const NIGHT = ["夜深了，", "还没睡呀，"];
const LINES = [
  "开启今天的任务吧",
  "今天想做点什么？",
  "有什么要交给我的？",
  "说说你的想法吧",
  "从哪里开始呢？",
  "一起把它做出来",
  "准备好了，随时开始",
  "接着上次的继续吧",
];
const LAST_LINE_KEY = "cchub.greetingLine";

function greeting(hour: number, random = Math.random): string {
  const hellos = HELLOS.find(([from, to]) => hour >= from && hour < to)?.[2] ?? NIGHT;
  const last = Number(localStorage.getItem(LAST_LINE_KEY));
  let line = Math.floor(random() * LINES.length);
  if (line === last) line = (line + 1) % LINES.length;
  localStorage.setItem(LAST_LINE_KEY, String(line));
  return hellos[Math.floor(random() * hellos.length)] + LINES[line];
}

/** 应用图标（同 `desktop/icons/source.svg`）：两个 C 用强调色，圆点用正文色，深色主题下也看得见。 */
export function AppMark() {
  return (
    <svg className="app-mark" viewBox="0 0 512 512" aria-hidden="true">
      <g transform="translate(256 256) scale(1.26) translate(-264 -256)">
        <g fill="none" stroke="var(--accent)" strokeWidth="44" strokeLinecap="round">
          <path d="M 370.9 159.6 A 150 150 0 1 0 370.9 352.4" />
          <path d="M 309.6 211 A 70 70 0 1 0 309.6 301" />
        </g>
        <circle cx="406" cy="256" r="34" fill="currentColor" />
      </g>
    </svg>
  );
}

/**
 * 在哪儿干活（用户 12-22：设备是设备、项目是项目）：先选设备，再选这台上用过的项目，最后一项打开别的文件夹。
 * 换设备会自动选上那台最近用过的项目，一个都没用过就直接打开它的文件夹（`store.chooseDevice`）。
 */
function WorkspaceChips({ store }: { store: Store }) {
  const { project, device } = describeCwd(store.cwd);
  const recent = store.recentWorkspaces();
  const devices = [...deviceList(store.devices, store.mainSessions()), { name: SERVER_GROUP, state: "online" as const }];
  const offline = devices.some((d) => d.name === device && d.state === "offline");
  const projects = projectsOn(recent, device);
  const count = (name: string) => projectsOn(recent, name).length;
  return (
    <div className="chips">
      <Dropdown className="chip-dd" align="left" label="选择设备"
        button={<><Icon name="devices" size={13} /><span>{device || "选择设备"}</span>{offline ? <small className="bad">离线</small> : null}<Icon name="down" size={10} /></>}>
        {(close) => devices.map((d) => (
          <MenuItem key={d.name} checked={d.name === device} disabled={d.state === "offline"}
            label={<span className={`dev-opt ${d.state}`}><i />{d.name}</span>}
            hint={d.state === "offline" ? "离线" : count(d.name) ? `${count(d.name)} 个项目` : undefined}
            onClick={() => { close(); if (d.name !== device) store.chooseDevice(d.name); }} />
        ))}
      </Dropdown>
      <Dropdown className="chip-dd" align="left" label="选择项目"
        button={<><Icon name="folder" size={13} /><span title={store.cwd || undefined}>{project || "选择项目"}</span><Icon name="down" size={10} /></>}>
        {(close) => (
          <>
            {projects.map((p) => <MenuItem key={p.cwd} checked={p.cwd === store.cwd} label={<span title={p.cwd}>{p.project}</span>} hint={p.hint || undefined} onClick={() => { close(); store.chooseWorkspace(p.cwd); }} />)}
            {/* 手机上不能浏览文件夹，只能输路径，不用先进设备。 */}
            <MenuItem icon="folder" label={isAndroid ? "输入别的路径…" : "打开别的文件夹…"} onClick={() => { close(); store.openWorkspace(isAndroid ? undefined : device || undefined); }} />
          </>
        )}
      </Dropdown>
    </div>
  );
}

export function Welcome({ store }: { store: Store }) {
  const input = useInput(store, NEW_DRAFT, store.cwd, sentHistory);
  const { text, setText } = input;
  // 没动过就跟着默认走（默认改了、模型列表晚到都跟着变）；刷新后回到默认，不回到 CLI 的 “Default”。
  const [chosenModel, setModel] = useState<string>();
  const [chosenEffort, setEffort] = useState<{ value?: string }>();
  const model = chosenModel ?? store.defaultModel;
  const effort = chosenEffort ? chosenEffort.value : store.defaultEffort;
  const send = () => {
    if (!input.hasContent) return;
    if (!input.images.length && isResumeCommand(text)) {
      input.resetHistory();
      setText("");
      store.openResume();
      return;
    }
    // 还没选过项目时先选，文字留在输入框里。
    if (!store.cwd) {
      store.openWorkspace();
      return;
    }
    const full = input.take();
    store.newSession(full.text, store.cwd, model ?? "", effort, full.images);
  };
  const commands = useCommandMenu(store.commandsFor(), text, input.setTextAtEnd);
  const mention = useMentionMenu(store, text, setText, input.ref);
  const live = store.mainSessions();
  const running = live.filter((s) => s.running && s.thread.phase !== "idle").length;
  const waiting = live.filter((s) => store.waits(s)).length;
  const recent = store.recentWorkspaces().slice(0, 4);
  // 打开新会话页时选一次，之后重画不变。
  const [hello] = useState(() => greeting(new Date().getHours()));
  return (
    <section className="welcome">
      <h1 className="greeting"><AppMark />{hello}</h1>
      {running || waiting ? (
        <p className="welcome-status">
          {waiting ? <span className="wait"><i />{waiting} 个会话等你决定</span> : null}
          {running ? <span><i />{running} 个会话正在干活</span> : null}
        </p>
      ) : null}
      <WorkspaceChips store={store} />
      <Box menu={mention.menu ?? commands.menu} onSubmit={send}>
        <div className={`box tall${input.hover ? " drop" : ""}`}>
          <FileChips store={store} draftKey={NEW_DRAFT} files={input.files} images={input.images} />
          <textarea
            ref={input.ref}
            autoFocus={!isTouch}
            aria-label="输入任务"
            onPaste={input.onPaste}
            placeholder="描述任务，它会在后台持续运行，需要你时再叫你；可以拖入文件或粘贴截图"
            value={text}
            onChange={(event) => { commands.setClosedFor(null); setText(event.target.value); mention.track(event.target); }}
            onSelect={(event) => mention.track(event.currentTarget)}
            onFocus={(event) => mention.track(event.currentTarget)}
            onBlur={() => mention.track(null)}
            onKeyDown={(event) => {
              if (mention.onKeyDown(event) || commands.onKeyDown(event) || input.onHistoryKeyDown(event, commands.setClosedFor)) return;
              if (!isTouch && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className="tools">
            {store.agents.absent ? null : <CollabMenu store={store} draftKey={NEW_DRAFT} cwd={store.cwd} />}
            <span className="grow" />
            <ModelMenu
              models={store.models}
              model={model}
              effort={effort}
              defaultModel={store.defaultModel}
              defaultEffort={store.defaultEffort}
              onOpen={() => store.refreshModels()}
              onChange={setModel}
              onEffort={(value) => setEffort({ value })}
              onDefaults={(change) => store.setDefaults(change)}
            />
            <button className={`send${input.hasContent ? " ready" : ""}`} aria-label="发送" title="发送（Enter）" disabled={!input.hasContent}><Icon name="enter" size={15} /></button>
          </div>
        </div>
      </Box>
      {recent.length ? (
        <div className="recent">
          <span className="recent-label">最近的项目</span>
          {recent.map((cwd) => {
            const where = describeCwd(cwd);
            return (
              <button type="button" key={cwd} className={`recent-chip${cwd === store.cwd ? " on" : ""}`} title={cwd} onClick={() => store.chooseWorkspace(cwd)}>
                <Icon name="folder" size={12} />{where.project}{where.device ? <small>{where.device}</small> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
