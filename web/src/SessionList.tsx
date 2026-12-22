import { Fragment, memo, useEffect, useState } from "react";
import { pageVisible } from "./platform.ts";
import { Dropdown, MenuItem, Meter, quotaPercent, rowState, sessionStatus, SessionMenu, STATE_ORDER, StateIcon } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import { deviceColorMap, deviceColorVars } from "./deviceColors.ts";
import { DEVICE_STATE, deviceList, deviceOf, groupByDate, deviceRecent, groupDevices, orderProjects, saveOrder, SERVER_GROUP, sidebarStatusSource, type DeviceEntry } from "./sidebar.ts";
import { describeCwd } from "./paths.ts";
import { useProjectDrag } from "./projectDrag.ts";
import type { HostLoad } from "./generated/HostLoad.ts";
import { formatLoad, level, memoryPercent, percent } from "./hostload.ts";
import type { Session, Store } from "./store.ts";

type StatusFilter = "all" | "wait" | "running";
type GroupBy = "project" | "date";

const VISIBLE_SESSIONS = 5;
/** 每台设备项目列表下「最近对话」最多列几条；先显示 `VISIBLE_SESSIONS` 条，其余点「展开显示」。 */
const RECENT_SESSIONS = 20;
const COLLAPSED_KEY = "cchub.collapsedProjects";
const FILTER_KEY = "cchub.sideFilter";
const GROUP_KEY = "cchub.sideGroup";
const DEVICE_KEY = "cchub.deviceFilter";
/** 拖出来的项目顺序（完整 cwd 列表），只存在这台电脑上。 */
const ORDER_KEY = "cchub.projectOrder";

function useStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = localStorage.getItem(key) as T | null;
    return raw && allowed.includes(raw) ? raw : fallback;
  });
  return [value, (next: T) => { setValue(next); localStorage.setItem(key, next); }];
}

/**
 * 这一行显示的全部内容。`Session` 是原地修改的对象，不能按引用比较，
 * 用它判断要不要重画：任何事件都会让侧栏重渲染，没变的行跳过。
 */
function SessionRow(props: { store: Store; session: Session; project?: string }) {
  const { store, session } = props;
  const waits = (s: Session) => store.waits(s);
  const source = sidebarStatusSource(session, store.sides(session.id), waits);
  const waiting = waits(source.session);
  const state = rowState(source.session, waiting);
  const status = source.prefix + sessionStatus(source.session);
  // 等你：Claude 的卡片没回答、Claude 发了提醒，或别家等你批准的请示（`store.waits`）；侧边对话在等你时主对话这一行替它提示。
  const hint = waiting ? source.prefix + store.waitHint(source.session) : "";
  // 侧边对话在等你时，点这一行直接打开那个侧边对话（可能不是窗格里正看着的那个）。
  return <SessionRowView {...props} open={source.session.id} title={session.title} state={state} status={status} hint={hint} current={store.selected === session.id} running={session.running} />;
}

/** 会话行只有一行：状态和标题。等你决定的会话多一行提示，这是不能漏看的。 */
const SessionRowView = memo(function SessionRowView({ store, session, open, project, title, state, status, hint, current }: {
  store: Store; session: Session; open: string; project?: string; title: string; state: ReturnType<typeof rowState>; status: string; hint: string; current: boolean; running: boolean;
}) {
  return (
    <div className={`row-wrap${current ? " current" : ""}`}>
      <button className={`row session${current ? " current" : ""}`} title={status ? `${title}\n${status}` : title} onClick={() => store.select(open)}>
        <StateIcon state={state} />
        <span className="name">
          <span className="title">{title}{project ? <em>{project}</em> : null}</span>
          {hint ? <small>{hint}</small> : null}
        </span>
      </button>
      <Dropdown className="row-more" fixed label={`${session.title} 的操作`} button={<Icon name="more" size={14} />}>
        {(close) => <SessionMenu store={store} session={session} close={close} />}
      </Dropdown>
    </div>
  );
});

/** 项目组的拖动：`section` 是所在设备；`mark` 是拖动时这组上下哪边画插入线。 */
interface GroupDrag {
  section: string;
  start: (event: React.PointerEvent<HTMLElement>) => void;
  dragging: boolean;
  mark?: "before" | "after";
}

function Group({ store, id, label, sub, sessions, collapsed, toggle, withProject, recent, onNew, drag }: {
  store: Store;
  id: string;
  label: string;
  sub?: string;
  sessions: Session[];
  collapsed: boolean;
  toggle: () => void;
  withProject?: boolean;
  /** 设备下的「最近对话」：标题弱一点，和项目名区分开。 */
  recent?: boolean;
  /** 项目组标题右边的「新建对话」：直接在这个项目目录开新会话，不用再选工作区。 */
  onNew?: () => void;
  /** 能拖动调整顺序时才有（「按设备和项目」、显示全部会话时的项目组）。 */
  drag?: GroupDrag;
}) {
  const [showAll, setShowAll] = useState(false);
  // 收起时整组藏起来，组标题右侧显示组里最要紧的状态，等你决定的不会被漏掉。
  const waits = (s: Session) => store.waits(s);
  const stateOf = (s: Session) => {
    const source = sidebarStatusSource(s, store.sides(s.id), waits).session;
    return rowState(source, waits(source));
  };
  const shown = collapsed ? [] : sessions.filter((s, i) => showAll || i < VISIBLE_SESSIONS || s.id === store.selected || stateOf(s) === "wait");
  const hidden = collapsed ? 0 : sessions.length - shown.length;
  const state = collapsed ? STATE_ORDER.find((value) => value && sessions.some((s) => stateOf(s) === value)) : undefined;
  return (
    <div
      className={`group${collapsed ? " closed" : ""}${recent ? " recent-chats" : ""}${drag?.dragging ? " dragging" : ""}${drag?.mark ? ` drop-${drag.mark}` : ""}`}
      data-section={drag?.section}
      data-key={drag ? id : undefined}
    >
      <div className={`group-top${onNew ? " has-new" : ""}`}>
        <button
          className={`group-head${drag ? " movable" : ""}`}
          title={recent ? undefined : drag ? `${id || SERVER_GROUP}\n按住拖动可以调整顺序` : id || undefined}
          aria-expanded={!collapsed}
          onClick={toggle}
          onPointerDown={drag?.start}
        >
          <span className="name">{label}{sub ? <em>{sub}</em> : null}</span>
          {state ? <StateIcon state={state} /> : null}
          <Icon name="chev" size={10} className="fold" />
        </button>
        {onNew ? (
          <button type="button" className="group-new" title={`在 ${label} 新建对话`} aria-label={`在 ${label} 新建对话`} onClick={onNew}>
            <Icon name="compose" size={14} />
          </button>
        ) : null}
      </div>
      {shown.map((s) => <SessionRow key={s.id} store={store} session={s} project={withProject ? describeCwd(s.cwd).project || SERVER_GROUP : undefined} />)}
      {/* `show-all` 是给检查脚本认的（scripts/scroll-check.mjs），文案改了不影响。 */}
      {hidden > 0 ? <button className="row more show-all" onClick={() => setShowAll(true)}>展开显示（{hidden}）</button> : null}
      {showAll && !collapsed && sessions.length > VISIBLE_SESSIONS ? <button className="row more" onClick={() => setShowAll(false)}>收起</button> : null}
    </div>
  );
}

type QuotaWindow = Store["limits"]["fiveHour"];

/** 没有数据时也占一行、显示 “—”，几行额度始终对齐（Fable 额度要等 Fable 回复后才有）。 */
function QuotaLine({ label, window }: { label: string; window: QuotaWindow }) {
  const value = quotaPercent(window);
  return (
    <div className="quota-line">
      <span>{label}</span>
      <Meter value={value} />
      <b>{value != null ? `${Math.round(value * 100)}%` : "—"}</b>
    </div>
  );
}

const DEVICES_REFRESH_MS = 60_000;

/** 侧栏底部：额度进度（点开窗格看重置时间）。设备状态在顶部的设备切换器里。 */
function Status({ store }: { store: Store }) {
  const { fiveHour, sevenDay } = store.limits;
  const openUsage = () => store.togglePane("usage");
  // 页面看得见时每分钟刷新一次在线状态；切回窗口时补一次。
  useEffect(() => {
    const tick = () => { if (pageVisible()) store.requestDevices(); };
    const timer = setInterval(tick, DEVICES_REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [store]);
  return (
    <>
      {fiveHour || sevenDay ? (
        <div className="side-quota" role="button" tabIndex={0} title="查看使用情况和重置时间" onClick={openUsage} onKeyDown={(event) => { if (event.key === "Enter") openUsage(); }}>
          <QuotaLine label="5 小时" window={fiveHour} />
          <QuotaLine label="本周" window={sevenDay} />
          <QuotaLine label="Fable" window={store.limits.fable} />
        </div>
      ) : null}
    </>
  );
}

/**
 * “全部设备”时设备之间的分隔线：设备名在中间、左右两条线，名字和线都用这台设备的颜色（外观里可自选）；离线时名字后带红色“离线”。
 * 只是分隔，不是一层可折叠的标题（三层结构用户试过觉得别扭）。
 */
function DeviceRule({ name, color, state }: { name: string; color: number; state?: string }) {
  return (
    <div className="dev-rule" style={deviceColorVars(color)} role="separator" aria-label={name}>
      <span>{name}{state === "offline" ? <small>离线</small> : state === "warn" ? <small className="warn">目录读不到</small> : null}</span>
    </div>
  );
}

/**
 * 会话栏顶部的设备切换器（参考 SaaS 的工作区切换器）：选“全部设备”或某一台，列表只显示它的项目。
 * 菜单里是每台设备的在线状态和项目数，替代原来底部的设备列表。浏览、挂载设备目录在新建会话的“选择工作区”里。
 */
function DeviceSwitcher({ devices, current, onChange }: {
  devices: DeviceEntry[];
  current: string | null;
  onChange: (device: string | null) => void;
}) {
  const active = current ? devices.find((d) => d.name === current) : undefined;
  const bad = devices.some((d) => d.state === "offline" || d.state === "warn");
  const label = current ?? "全部设备";
  const dotClass = active ? active.state : current === SERVER_GROUP ? "online" : bad ? "warn" : "online";
  return (
    <Dropdown
      className="dev-switch"
      label="切换设备"
      align="left"
      button={<><i className={`dot ${dotClass}`} /><span>{label}</span><Icon name="down" size={11} /></>}
    >
      {(close) => (
        <>
          <MenuItem label="全部设备" checked={current === null} onClick={() => { onChange(null); close(); }} />
          <div className="menu-sep" />
          {devices.map((d) => (
            <MenuItem
              key={d.name}
              label={<span className={`dev-opt ${d.state}`}><i />{d.name}</span>}
              hint={d.state === "online" ? (d.projects.length ? `${d.projects.length} 个项目` : "在线") : DEVICE_STATE[d.state]}
              checked={current === d.name}
              onClick={() => { onChange(d.name); close(); }}
            />
          ))}
          <MenuItem label={<span className="dev-opt online"><i />{SERVER_GROUP}</span>} checked={current === SERVER_GROUP} onClick={() => { onChange(SERVER_GROUP); close(); }} />
        </>
      )}
    </Dropdown>
  );
}

/** 会话栏底部：额度、设备和连接状态，不随图标栏的视图切换。外观和连接设置在图标栏的齿轮菜单里。 */
export function SideFooter({ store }: { store: Store }) {
  const conn = store.connection;
  const connClass = !store.url ? "bad" : conn === "connected" ? "ok" : conn === "disconnected" ? "bad" : "pending";
  const connText = !store.url ? "未连接服务器" : conn === "connected" ? "已连接" : conn === "disconnected" ? "已断开" : "重连中";
  // 负载和会话列表一起刷新（连上、回到窗口时，见 `store.refresh`），平时不轮询；「服务器」窗格打开时每 5 秒一次。
  const load = conn === "connected" ? store.hostLoad.load : null;
  return (
    <div className="side-bottom">
      <Status store={store} />
      <div className="side-foot">
        <button className={`conn ${connClass}`} title="连接服务器" onClick={() => store.toggleSettings()}>
          <i />
          <span>{connText}</span>
          {/* 旧 hubd 不支持负载统计、或第一次统计还没回来时，照旧显示可用内存。 */}
          {conn === "connected" && !load && store.memAvailableMb != null ? <small title="服务器可用内存">可用 {store.memAvailableMb} MB</small> : null}
        </button>
        {load ? <HostLoadButton store={store} load={load} /> : null}
      </div>
    </div>
  );
}

/** 「已连接」右边的服务器 CPU 和内存，点开「服务器」窗格看各会话的占用。 */
function HostLoadButton({ store, load }: { store: Store; load: HostLoad }) {
  const cpu = percent(load.cpu_permille);
  const mem = memoryPercent(load);
  const title = `服务器 ${load.cpus} 核 · CPU ${cpu}% · 负载 ${formatLoad(load.load_x100[0] ?? 0)}\n内存已用 ${load.mem_total_mb - load.mem_available_mb} / ${load.mem_total_mb} MB，可用 ${load.mem_available_mb} MB\n点开看各会话占多少`;
  return (
    <button type="button" className={`host-load${store.pane === "server" ? " on" : ""}`} title={title} onClick={() => store.togglePane("server")}>
      <span className={level(cpu)}>CPU {cpu}%</span>
      <span className="sep">·</span>
      <span className={level(mem)}>内存 {Math.round(mem)}%</span>
    </button>
  );
}

/** 首页视图的会话栏内容：新建会话、过滤分组、会话列表。 */
export function SessionsPane({ store }: { store: Store }) {
  const [filter, setFilter] = useStored<StatusFilter>(FILTER_KEY, "all", ["all", "wait", "running"]);
  const [groupBy, setGroupBy] = useStored<GroupBy>(GROUP_KEY, "project", ["project", "date"]);
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  const toggle = (key: string) => {
    const next = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  };
  const [device, setDeviceState] = useState<string | null>(() => localStorage.getItem(DEVICE_KEY));
  const setDevice = (next: string | null) => {
    setDeviceState(next);
    if (next) localStorage.setItem(DEVICE_KEY, next);
    else localStorage.removeItem(DEVICE_KEY);
  };
  const all = store.mainSessions();
  const waits = (s: Session) => store.waits(s);
  const waiting = (s: Session) => waits(sidebarStatusSource(s, store.sides(s.id), waits).session);
  const devices = deviceList(store.devices, all);
  const sessions = all.filter((s) => (filter === "all" || (filter === "wait" ? waiting(s) : s.running)) && (!device || deviceOf(s.cwd) === device));
  // 只有两层：项目 → 会话。“全部设备”时同一设备的项目排在一起，设备之间一条带设备名的彩色分隔线；选了某台设备就不画。
  const [order, setOrderState] = useState<string[]>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
      return Array.isArray(value) ? value.filter((k) => typeof k === "string") : [];
    } catch {
      return [];
    }
  });
  const setOrder = (next: string[]) => {
    setOrderState(next);
    if (next.length) localStorage.setItem(ORDER_KEY, JSON.stringify(next));
    else localStorage.removeItem(ORDER_KEY);
  };
  const dragging = useProjectDrag((_section, keys) => setOrder(saveOrder(order, keys)));
  // 拖过顺序后项目按拖的顺序排（新项目排最前），否则按最近使用。
  const sections = groupBy === "project" ? groupDevices(sessions).map((d) => ({ ...d, projects: orderProjects(d.projects, order) })) : [];
  // 只看一部分会话时项目不全，拖了会把没显示的项目顺序打乱，所以只在显示全部时能拖。
  const movable = groupBy === "project" && filter === "all";
  const tagged = !device && sections.length > 1;
  const states = new Map<string, string>(devices.map((d) => [d.name, d.state]));
  const colors = deviceColorMap(store);
  // 每台设备的项目列表下面列「最近对话」（这台设备上最近发过言的会话，跨项目），项目组都收起时也能直接点到；
  // 只看「等你决定」「运行中」时不列；设备只有一个项目时也不列（和那个项目组重复）。
  const recentGroup = (d: (typeof sections)[number]) => {
    const recent = filter === "all" ? deviceRecent(d, RECENT_SESSIONS) : [];
    return recent.length ? [{ id: `#recent:${d.device}`, label: "最近对话", sub: undefined, device: tagged ? d.device : undefined, sessions: recent, recent: true, cwd: "", section: d.device, index: -1, count: 0 }] : [];
  };
  const groups = groupBy === "project"
    ? sections.flatMap((d) => [...d.projects.map((g, index) => ({ id: g.key, label: g.project, sub: g.device || undefined, device: tagged ? d.device : undefined, sessions: g.sessions, recent: false, cwd: g.key, section: d.device, index, count: d.projects.length })), ...recentGroup(d)])
    : groupByDate(sessions, Math.floor(Date.now() / 1000)).map((g) => ({ id: g.key, label: g.label, sub: undefined, device: undefined, sessions: g.sessions, recent: false, cwd: "", section: "", index: 0, count: 0 }));
  const dragOf = (g: (typeof groups)[number]): GroupDrag | undefined => {
    if (!movable || g.recent) return undefined;
    const d = dragging.drag?.section === g.section ? dragging.drag : null;
    // 插入线画在目标位置那一组的上边；拖到最后时画在最后一组的下边。目标就是原处（紧挨着自己的上下）时不画。
    const from = d ? groups.findIndex((x) => x.id === d.key && x.section === d.section && !x.recent) : -1;
    const at = from >= 0 ? groups[from]!.index : -1;
    const moved = d && at >= 0 && d.index !== at && d.index !== at + 1;
    const mark = !moved ? undefined : d.index === g.index ? "before" : d.index === g.count && g.index === g.count - 1 ? "after" : undefined;
    return { section: g.section, start: (event) => dragging.start(event, g.id, g.section), dragging: dragging.drag?.key === g.id, mark };
  };
  const newIn = (cwd: string) => () => {
    store.chooseWorkspace(cwd);
    store.select(null);
  };
  const filterLabel = filter === "wait" ? "等你决定" : filter === "running" ? "运行中" : "";
  return (
    <>
      <button className="row new" onClick={() => store.select(null)}>
        <Icon name="plus" size={14} /><span className="name">新建会话</span>
      </button>
      <div className="side-head">
        <DeviceSwitcher devices={devices} current={device} onChange={setDevice} />
        {filterLabel ? <button type="button" className="side-filter-tag" title="显示全部会话" onClick={() => setFilter("all")}>{filterLabel}<Icon name="close" size={10} /></button> : null}
        <Dropdown className="side-filter" label="过滤和分组" align="left" button={<Icon name="gear" size={14} />}>
          {(close) => (
            <>
              <div className="menu-title">显示</div>
              <MenuItem label="全部会话" checked={filter === "all"} onClick={() => { setFilter("all"); close(); }} />
              <MenuItem label="等你决定" hint={String(all.filter(waiting).length)} checked={filter === "wait"} onClick={() => { setFilter("wait"); close(); }} />
              <MenuItem label="运行中" hint={String(all.filter((s) => s.running).length)} checked={filter === "running"} onClick={() => { setFilter("running"); close(); }} />
              <div className="menu-sep" />
              <div className="menu-title">分组</div>
              <MenuItem label="按设备和项目" checked={groupBy === "project"} onClick={() => { setGroupBy("project"); close(); }} />
              <MenuItem label="按时间" checked={groupBy === "date"} onClick={() => { setGroupBy("date"); close(); }} />
              {order.length ? (
                <>
                  <div className="menu-sep" />
                  <MenuItem label="项目恢复按最近使用排序" onClick={() => { setOrder([]); close(); }} />
                </>
              ) : null}
            </>
          )}
        </Dropdown>
      </div>
      <div className="side-scroll">
        {groups.map((g, i) => (
          <Fragment key={g.id}>
            {g.device && g.device !== groups[i - 1]?.device ? <DeviceRule name={g.device} color={colors.get(g.device) ?? 0} state={states.get(g.device)} /> : null}
            <Group
              store={store}
              id={g.id}
              label={g.label}
              sub={g.sub}
              sessions={g.sessions}
              collapsed={collapsed.includes(g.id)}
              toggle={() => { if (!dragging.swallowClick()) toggle(g.id); }}
              withProject={groupBy === "date" || g.recent}
              recent={g.recent}
              onNew={g.cwd ? newIn(g.cwd) : undefined}
              drag={dragOf(g)}
            />
          </Fragment>
        ))}
        {!groups.length && all.length ? (
          <p className="side-empty">
            {device ? `${device} 上` : ""}没有{filter === "wait" ? "等你决定的" : filter === "running" ? "运行中的" : ""}会话。
            <button className="link-btn" onClick={() => { setFilter("all"); setDevice(null); }}>显示全部</button>
          </p>
        ) : null}
        {!all.length ? <p className="side-empty">还没有会话</p> : null}
      </div>
    </>
  );
}
