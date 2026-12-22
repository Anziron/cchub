import { useEffect, useState, useSyncExternalStore } from "react";
import { AgentsMain, AgentsSide } from "./AgentsPane.tsx";
import { BotList } from "./BotList.tsx";
import { BotMain } from "./BotThread.tsx";
import { CachePanel } from "./CachePanel.tsx";
import { Composer, Welcome } from "./Composer.tsx";
import { ConfirmDialog, ConnectDialog, RenameDialog, ResumeDialog, WorkspaceDialog } from "./Dialogs.tsx";
import { loadAppearance, resolveTheme, saveAppearance, type Appearance } from "./appearance.ts";
import { Icon } from "./Icon.tsx";
import type { Todo } from "./model.ts";
import { PaneView } from "./Panes.tsx";
import { customFrame, isAndroid, isNarrow, pageVisible, takeOpenedSession } from "./platform.ts";
import { Rail, ViewTabs, type ViewDef } from "./Rail.tsx";
import { currentWidth, initLayoutVars, LAYOUT_EVENT, PANE_SIZING, Resizer, SIDE_PANE_SIZING, SIDE_SIZING } from "./Resizer.tsx";
import { SessionsPane, SideFooter } from "./SessionList.tsx";
import { GLOBAL_PANES } from "./nav.ts";
import type { Session, Store } from "./store.ts";
import { ThreadView } from "./Thread.tsx";
import { TopBar } from "./TopBar.tsx";
import { TitleBar } from "./WindowControls.tsx";

function useAppearance() {
  const [look, setLook] = useState<Appearance>(() => loadAppearance(localStorage, matchMedia("(prefers-color-scheme: dark)").matches));
  useEffect(() => {
    const { theme, tone } = resolveTheme(look.theme);
    const d = document.documentElement.dataset;
    d.theme = theme;
    d.tone = tone;
    d.font = look.font;
    d.size = look.size;
    saveAppearance(localStorage, look);
  }, [look]);
  return [look, (patch: Partial<Appearance>) => {
    const root = document.documentElement;
    root.classList.add("switching");
    setLook((a) => ({ ...a, ...patch }));
    setTimeout(() => root.classList.remove("switching"), 280);
  }] as const;
}

/** 待办进度条：窄屏和没开待办窗格时显示在对话上方。 */
function TodoBar({ todos, onOpen }: { todos: Todo[]; onOpen: () => void }) {
  if (!todos.length) return null;
  const done = todos.filter((t) => t.status === "completed").length;
  const doing = todos.find((t) => t.status === "in_progress");
  return (
    <button type="button" className="todo" onClick={onOpen} title="查看待办">
      <span className="bar"><i style={{ width: `${(done / todos.length) * 100}%` }} /></span>
      <span className="now">{doing?.activeForm ?? doing?.content ?? (done === todos.length ? "全部完成" : todos[done]?.content)}</span>
      <span className="count">{done} / {todos.length}</span>
    </button>
  );
}

/** 首页视图的主区域：顶栏、提示、会话（或新会话页）和右侧窗格。 */
function HomeMain({ store }: { store: Store }) {
  const session = store.selected ? store.sessions.get(store.selected) : undefined;
  const conn = store.connection;
  return (
    <>
      <TopBar store={store} session={session} />
      {conn === "disconnected" || (conn === "connecting" && store.url) ? (
        <div className="notice on"><Icon name="alert" /><span>与服务器的连接已断开，任务仍在服务器上运行。正在重连…</span></div>
      ) : null}
      {session && !session.deviceOnline ? (
        <div className="notice on"><Icon name="alert" /><span>设备离线。新消息已排队，这段时间的文件错误可能由离线造成，写入也可能不完整。</span></div>
      ) : null}
      {store.error ? (
        <div className="notice on"><Icon name="alert" /><span>{store.error}</span><button onClick={() => store.dismissError()}>知道了</button></div>
      ) : null}
      {session ? (
        <div className="main-body">
          <div className="chat" data-chat-session={session.id}>
            {store.pane !== "todos" ? <TodoBar todos={session.thread.todos} onOpen={() => store.openPane("todos")} /> : null}
            <ThreadView key={session.id} store={store} session={session} />
            <Composer key={`composer:${session.id}`} store={store} session={session} />
          </div>
          <PaneView store={store} session={session} />
        </div>
      ) : (
        <div className="main-body">
          <div className="chat"><Welcome store={store} /></div>
          <PaneView store={store} />
        </div>
      )}
    </>
  );
}

/** 协议版本不一致：连接层已停止收发，哪一边旧了就升级哪一边。 */
function VersionBlock({ store, problem }: { store: Store; problem: { server: number | null; client: number } }) {
  const serverOld = problem.server == null || problem.server < problem.client;
  return (
    <section className="version-block">
      <Icon name="alert" size={28} />
      <h2>{serverOld ? "服务器版本过旧，请升级服务器上的 hubd" : "客户端版本过旧，请升级 cchub"}</h2>
      <p>协议版本：服务器 {problem.server ?? "未知"}，客户端 {problem.client}。版本对不上时已停止收发，避免消息丢失或错乱。</p>
      <button type="button" className="btn solid" onClick={() => store.openSettings()}>打开连接设置</button>
    </section>
  );
}

/** 图标栏的视图。以后加插件、定时任务：各加一项（会话栏内容 + 主区域内容）。 */
const VIEWS: ViewDef[] = [
  { id: "home", label: "新会话", tab: "会话", icon: "home", side: SessionsPane, main: HomeMain, activate: (store) => store.goHome() },
  // 服务器配了 bot 才有；角标是所有 bot 里等你批准的卡片。
  { id: "bots", label: "Bot", icon: "bot", side: BotList, main: BotMain, shown: (store) => store.bots.available, badge: (store) => store.bots.openCount(), badgeHint: "张卡片等你批准" },
  // 设备 / 智能体登记表的配置：自动指派、派活记录、各执行器的设置。
  { id: "agents", label: "设备", tab: "设备", icon: "devices", side: AgentsSide, main: AgentsMain },
];

const RAIL_WIDTH = 48;
const PANEL_GAP = 8;
const MIN_MAIN = 480;
/** 窗格盖在对话区上的最大窗口宽度（见 styles.css），此时窗格不占对话区的宽度。 */
const PANE_OVERLAY_MAX = 1080;

/**
 * 消息区宽度（会话栏和停靠的窗格占去之后）低于 480px 时，会话栏改成浮层。
 * 手动收起时也按“展开后”算，这样点图标展开时知道该走浮层。窄屏抽屉不走这条。
 */
function useFloating(store: Store, session?: Session): boolean {
  // 窗格只在会话视图里显示。
  const pane = store.view === "home" && store.pane && (session || GLOBAL_PANES.includes(store.pane)) ? store.pane : null;
  const compute = () => {
    if (isNarrow()) return false;
    const docked = pane && innerWidth > PANE_OVERLAY_MAX ? currentWidth(pane === "side" ? SIDE_PANE_SIZING : PANE_SIZING) : 0;
    return innerWidth - RAIL_WIDTH - PANEL_GAP - currentWidth(SIDE_SIZING) - docked < MIN_MAIN;
  };
  // 调整窗口大小时 resize 事件很密：只在结果变化时才更新状态，避免整棵树（含长会话）跟着重画。
  const [floating, setFloating] = useState(compute);
  useEffect(() => {
    const on = () => setFloating(compute());
    on();
    addEventListener("resize", on);
    addEventListener(LAYOUT_EVENT, on);
    return () => { removeEventListener("resize", on); removeEventListener(LAYOUT_EVENT, on); };
  }, [pane]);
  return floating;
}

export function App({ store }: { store: Store }) {
  // 渲染前读一次本地保存的宽度（demo 的 ?sidew= 也要先写进去）。
  useState(initLayoutVars);
  useSyncExternalStore(store.subscribe, store.getVersion);
  const [look, setLook] = useAppearance();
  const session = store.selected ? store.sessions.get(store.selected) : undefined;

  // 窗口回到前台时刷新一次会话列表和内存，平时不轮询。
  useEffect(() => {
    const onFocus = () => { if (store.connection === "connected") store.refresh(); };
    addEventListener("focus", onFocus);
    return () => removeEventListener("focus", onFocus);
  }, [store]);

  // 窗口看不见时暂停动画；只是失去焦点（放在旁边看着）不暂停。
  useEffect(() => {
    const sync = () => document.body.classList.toggle("paused", !pageVisible());
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  // Android 上由系统回调：返回键，以及从通知跳到对应会话。
  useEffect(() => {
    if (!isAndroid) return;
    const hooks = window as unknown as Record<string, unknown>;
    hooks.__cchubBack = () => store.back();
    hooks.__cchubOpen = (id: string) => { store.select(id); return true; };
    void takeOpenedSession().then((id) => { if (id) store.select(id); });
    const onVisible = () => { if (!document.hidden && store.connection === "connected") store.refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [store]);

  // Ctrl+O：普通档（工具合并）和详细档（逐条显示）切换，和官方一致。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        store.toggleVerbose();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [store]);

  const floating = useFloating(store, session);

  // Ctrl+B 收起 / 展开会话栏，和再点一次当前视图图标一样；浮层展开时 Esc 收回。窄屏抽屉不受影响。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        store.toggleSide(floating);
      } else if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        // Alt+← / Alt+→ 后退 / 前进，和浏览器一样
        event.preventDefault();
        store.go(event.key === "ArrowLeft" ? -1 : 1);
      } else if (event.key === "Escape" && floating && store.sideFloatOpen) {
        store.closeSideFloat();
      }
    };
    // 鼠标侧键（第 4、5 键）后退 / 前进
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
        store.go(event.button === 3 ? -1 : 1);
      }
    };
    addEventListener("keydown", onKey);
    addEventListener("mouseup", onMouse);
    return () => { removeEventListener("keydown", onKey); removeEventListener("mouseup", onMouse); };
  }, [store, floating]);

  const views = VIEWS.filter((v) => !v.shown || v.shown(store));
  const view = views.find((v) => v.id === store.view) ?? views[0];
  const Side = view.side;
  const Main = view.main ?? HomeMain;
  const classes = ["app"];
  if (store.showDrawer) classes.push("drawer");
  if (customFrame()) classes.push("frame-custom");
  if (floating) classes.push("float", ...(store.sideFloatOpen ? ["float-open"] : []));
  else if (store.sideCollapsed) classes.push("collapsed");
  return (
    <div className={classes.join(" ")}>
      {customFrame() ? <TitleBar store={store} floating={floating} /> : null}
      <Rail store={store} views={views} floating={floating} look={look} onLook={setLook} />
      <div className="panel">
        <aside className="side">
          <ViewTabs store={store} views={views} />
          <div className="side-body"><Side store={store} /></div>
          <SideFooter store={store} />
        </aside>
        <Resizer sizing={SIDE_SIZING} target="prev" label="调整会话栏宽度" />
        {floating && store.sideFloatOpen ? <div className="side-scrim" onMouseDown={() => store.closeSideFloat()} /> : null}
        <main className="main">
          {store.versionProblem ? <VersionBlock store={store} problem={store.versionProblem} /> : <Main store={store} />}
        </main>
      </div>
      {store.showSettings ? <ConnectDialog store={store} /> : null}
      {store.showWorkspace ? <WorkspaceDialog store={store} /> : null}
      {store.stopping ? <ConfirmDialog store={store} session={store.stopping} /> : null}
      {store.renaming ? <RenameDialog store={store} session={store.renaming} /> : null}
      {store.showResume ? <ResumeDialog store={store} /> : null}
      {store.cache.open ? <CachePanel store={store} /> : null}
    </div>
  );
}
