import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Icon } from "./Icon.tsx";
import { FONTS, SIZES, THEMES, type Appearance } from "./appearance.ts";
import { effortsFor, findModel, hubHost, hubUrl, modelDisplayName, pickableModels, runningTasks, splitModels, type ModelOption, type SlashCommand } from "./model.ts";
import { backgroundStatus, isAndroid, requestBatteryUnrestricted, type BackgroundStatus } from "./platform.ts";
import { deviceList, formatAgo, SERVER_GROUP } from "./sidebar.ts";

/** 浏览服务器本机目录时发给 hubd 的设备名（同 `server/src/workspace.rs` 的 `SERVER_DEVICE`）。 */
const SERVER_DEVICE = "@server";
import { describeCwd } from "./paths.ts";
import type { Session, Store } from "./store.ts";

/** 弹窗。Esc 只关弹窗，不能冒泡到窗口上变成中断任务。 */
/** `local`：只盖住对话区并在其中居中（和输入框对齐），要放在 `.main` 里渲染。 */
export function Modal({ title, onClose, children, className, local }: { title: string; onClose: () => void; children: ReactNode; className?: string; local?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, []);
  // 点击列表后焦点可能落到 body，所以在窗口的捕获阶段拦截，别处的 Esc 监听收不到。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className={local ? "overlay local" : "overlay"} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        ref={ref}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" aria-label="关闭" onClick={onClose}><Icon name="close" /></button>
        </header>
        {children}
      </div>
    </div>
  );
}

/** 通知依赖后台连接，权限没开时要让用户看得到。 */
function BackgroundPanel() {
  const [status, setStatus] = useState<BackgroundStatus | null>(null);
  useEffect(() => {
    const load = () => { void backgroundStatus().then(setStatus); };
    load();
    addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => { removeEventListener("focus", load); document.removeEventListener("visibilitychange", load); };
  }, []);
  if (!status) return null;
  return (
    <div className="background">
      {!status.notificationsAllowed ? <p className="help bad">通知权限已关闭，需要你决定时不会提醒。请到系统设置里打开。</p> : null}
      {status.batteryUnrestricted
        ? <p className="help">后台运行不受电池优化限制。</p>
        : <p className="help">系统可能在息屏后断开连接。<button type="button" className="link-btn" onClick={() => void requestBatteryUnrestricted()}>允许后台运行</button></p>}
    </div>
  );
}

export function ConnectDialog({ store }: { store: Store }) {
  const [host, setHost] = useState(() => hubHost(store.url));
  const [tried, setTried] = useState(false);
  const url = hubUrl(host);
  const current = tried && url === store.url;
  const status = !current
    ? null
    : store.connection === "connected"
      ? "已连接"
      : store.connection === "disconnected"
        ? "连接不上。请确认地址正确、服务器上的 hubd 在运行，并且这台设备已连上 Tailscale。"
        : "正在连接…";
  return (
    <Modal title="连接服务器" onClose={() => store.toggleSettings()}>
      <form onSubmit={(event) => { event.preventDefault(); if (url) { setTried(true); void store.connect(url); } }}>
        <label className="field">
          <span>服务器 IP</span>
          <input autoFocus inputMode="url" autoCapitalize="none"spellCheck={false} placeholder="100.x.x.x" value={host} onChange={(event) => { setHost(event.target.value); setTried(false); }} />
        </label>
        <p className="help">填服务器的 Tailscale 地址（在服务器上运行 <code>tailscale ip -4</code> 查看）。{isAndroid ? "手机上要先打开 Tailscale 并登录同一账号。" : <>本机 <code>ipconfig</code> 显示的是这台电脑自己的地址，不是服务器的。</>}</p>
        {status ? <p className={`help${store.connection === "disconnected" ? " bad" : ""}`} role="status">{status}</p> : null}
        {isAndroid ? <BackgroundPanel /> : null}
        <div className="actions end">
          <button type="button" className="btn quiet" onClick={() => store.toggleSettings()}>取消</button>
          <button className="btn solid" disabled={!url}>连接</button>
        </div>
      </form>
    </Modal>
  );
}

const lastSegment = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

export function WorkspaceDialog({ store }: { store: Store }) {
  const { device, path, parent, entries, error, loading } = store.browse;
  const [manual, setManual] = useState("");
  const recent = store.recentWorkspaces();
  // 设备列表带在线状态和项目数（原来的设备弹窗并进这里）。
  const states = new Map(deviceList(store.devices, store.mainSessions()).map((d) => [d.name, d]));
  const close = () => store.closeWorkspace();
  const onServer = device === SERVER_DEVICE;
  const up = () => {
    if (parent) store.browseTo(device, parent);
    else if (path && !onServer) store.browseTo(device, null);
    else store.browseTo(null, null);
  };
  return (
    <Modal title="选择工作区" onClose={close}>
      {!device && recent.length ? (
        <section className="picker">
          <h3>最近</h3>
          <div className="list short">
            {recent.map((cwd) => {
              const { project, device: where } = describeCwd(cwd);
              return (
                <button type="button" key={cwd} className="pick" title={cwd} onClick={() => store.chooseWorkspace(cwd)}>
                  <Icon name="folder" /><span>{project}</span><small>{where}</small>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
      {/* 第一版手机端不浏览和挂载新项目。 */}
      {isAndroid ? (!recent.length ? <p className="empty">还没有用过的工作区，可以手动输入路径。</p> : null) : (
      <section className="picker">
        {device ? (
          <div className="crumbs">
            <button type="button" className="icon" aria-label="上一级" onClick={up}><Icon name="back" /></button>
            <span title={path ?? device}>{onServer ? SERVER_GROUP : device}{path ? ` · ${path}` : ""}</span>
          </div>
        ) : (
          <h3 className="picker-head">
            设备
            <button type="button" className="link-btn" disabled={store.devicesLoading} onClick={() => store.requestDevices()}>
              {store.devicesLoading ? "正在检测…" : "重新检测"}
            </button>
          </h3>
        )}
        {!device && store.devicesError ? <p className="help bad" role="alert">{store.devicesError}</p> : null}
        <div className="list">
          {/* 服务器本机总在最前面：由 hubd 直接列目录，不依赖工作区命令，选中后不用挂载。 */}
          {!device ? (
            <button type="button" className="pick dev online" title="服务器上的目录" onClick={() => store.browseTo(SERVER_DEVICE, null)}>
              <i /><span>{SERVER_GROUP}</span><small>本机目录</small><Icon name="chev" size={13} />
            </button>
          ) : null}
          {loading ? <p className="empty">正在读取…</p> : null}
          {!loading && error ? <p className="empty bad">{error}</p> : null}
          {!loading && !error && !entries.length && device ? <p className="empty">没有子文件夹</p> : null}
          {!loading && !error
            ? entries.map((entry) => {
                const info = device ? undefined : states.get(entry);
                const state = info?.state ?? "unknown";
                const note = state === "offline" ? "离线：确认已开机并连上 Tailscale" : state === "warn" ? "在线，但有目录读不到" : info?.projects.length ? `${info.projects.length} 个项目` : "";
                return (
                  <button
                    type="button"
                    key={entry}
                    className={`pick${device ? "" : ` dev ${state}`}`}
                    title={entry}
                    onClick={() => (device ? store.browseTo(device, entry) : store.browseTo(entry, null))}
                  >
                    {device ? <Icon name="folder" /> : <i />}
                    <span>{device ? lastSegment(entry) : entry}</span>
                    {note ? <small>{note}</small> : null}
                    <Icon name="chev" size={13} />
                  </button>
                );
              })
            : null}
        </div>
      </section>
      )}
      {store.mountError ? <p className="help bad" role="alert">{store.mountError}</p> : null}
      <div className="actions end">
        {!device ? (
          <form className="manual" onSubmit={(event) => { event.preventDefault(); if (manual.startsWith("/")) store.chooseWorkspace(manual); }}>
            <input spellCheck={false} aria-label="服务器上的路径" placeholder="或输入服务器上的路径" value={manual} onChange={(event) => setManual(event.target.value)} />
            <button className="btn ghost" disabled={!manual.startsWith("/")}>使用</button>
          </form>
        ) : null}
        <button type="button" className="btn quiet" onClick={close}>取消</button>
        {device ? (
          <button type="button" className="btn solid" disabled={!path || loading || store.mounting} onClick={() => path && (onServer ? store.chooseWorkspace(path) : store.mount(device, path))}>
            {store.mounting ? "正在挂载…" : "选择这个文件夹"}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * 弹出菜单放在按钮上方还是下方，最高多高。新会话页的输入框在窗口中间，
 * 上方空间不够时菜单会被 `.main` 的 `overflow: hidden` 裁掉，滚也滚不到被裁的部分。
 */
/**
 * 菜单能显示的上下范围：最近一个会裁剪内容的祖先（`overflow` 不是 visible，如侧栏的会话列表、`.main`），
 * 再和窗口取交集。只按窗口算时，侧栏第二行的菜单会以为上方够放，结果被列表裁掉。
 */
function clipBounds(el: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = innerHeight;
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowY === "visible" && style.overflowX === "visible") continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
    break;
  }
  return { top, bottom };
}

/**
 * `fixed`：菜单按窗口定位（`position: fixed`），不受滚动列表裁剪，用于侧栏的会话行；
 * 此时按窗口判断上下，`align` 决定和按钮的哪一边对齐。
 */
export function useMenuFit(anchor: RefObject<HTMLElement | null>, open: boolean, deps: unknown[], fixed = false, align: "left" | "right" = "right", menuRef?: RefObject<HTMLElement | null>, up = false): CSSProperties {
  const [fit, setFit] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const measure = () => {
      const box = anchor.current!.getBoundingClientRect();
      const bounds = fixed ? { top: 0, bottom: innerHeight } : clipBounds(anchor.current!);
      const gap = 6 + 8;
      const above = box.top - bounds.top - gap;
      const below = bounds.bottom - box.bottom - gap;
      // 放到 body 下的菜单不在按钮里面，由调用方传进来。
      const menu = menuRef?.current ?? anchor.current!.querySelector<HTMLElement>(".menu");
      const need = menu ? menu.scrollHeight : 0;
      // 按窗口定位时优先往下（侧栏行菜单的自然方向），`up` 的除外（输入框里的「协同」）；其余优先往上（输入框上的菜单）。
      const down = fixed && !up ? below >= need || below > above : above < need && below > above;
      if (fixed) {
        const side = align === "left" ? { left: box.left, right: "auto" } : { right: innerWidth - box.right, left: "auto" };
        setFit(down
          ? { position: "fixed", top: box.bottom + 6, bottom: "auto", maxHeight: below, ...side }
          : { position: "fixed", bottom: innerHeight - box.top + 6, top: "auto", maxHeight: above, ...side });
        return;
      }
      setFit(down ? { top: "calc(100% + 6px)", bottom: "auto", maxHeight: below } : { maxHeight: above });
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [open, ...deps]);
  return fit;
}

/** 星号按钮：实心是默认，空心点了设为默认（不切换当前选择、不关菜单）。 */
function DefaultStar({ on, title, onSet }: { on: boolean; title: string; onSet: () => void }) {
  return (
    <i
      role="button"
      aria-pressed={on}
      className={`default-star${on ? " on" : ""}`}
      title={on ? title : `设为${title}`}
      onClick={(event) => { event.stopPropagation(); if (!on) onSet(); }}
    >
      <Icon name={on ? "star-fill" : "star"} size={14} />
    </i>
  );
}

/**
 * 模型和推理强度：上面一行是当前模型，点开换成模型列表；下面是强度滑块和档位名。
 * 拖滑块、点档位都不关菜单；强度不是默认强度时标题行右边可以恢复默认。
 * 默认用星号设：模型列表每行一个（实心是默认模型），“推理强度”标题旁一个（把当前档设为默认）。
 * CLI 的 `default` 项不列出，它指向的模型（或用户选的默认）就是 `defaultModel`。
 * 模型列表只列前几个，其余收在“更多模型”里（`splitModels`）；每次点开菜单都 `onOpen` 问一次最新的列表。
 */
export function ModelMenu({ models, model, nextModel, effort, defaultModel, defaultEffort, onOpen, onChange, onEffort, onDefaults }: {
  models: ModelOption[];
  model?: string;
  /** 一轮进行中选的模型，下一轮才生效。 */
  nextModel?: boolean;
  effort?: string;
  defaultModel?: string;
  /** “恢复默认”恢复到的强度，undefined 表示跟随模型。 */
  defaultEffort?: string;
  /** 菜单打开：问服务器要最新的模型列表，回来前先用手上这份。 */
  onOpen: () => void;
  onChange: (value: string) => void;
  onEffort: (effort?: string) => void;
  onDefaults: (change: { model?: string; effort?: string | null }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = pickableModels(models);
  const current = findModel(list, model);
  const { shown, more } = splitModels(list, [current?.value, defaultModel]);
  const modelName = current?.displayName ?? (model ? modelDisplayName(model) : "默认模型");
  const efforts = effortsFor(current);
  const index = efforts.findIndex((e) => e.value === effort);
  const effortLabel = index >= 0 ? efforts[index].label : undefined;
  // 没设过强度时滑块停在“中”附近，只是示意，标题显示“默认”。
  const position = index >= 0 ? index : Math.max(0, efforts.findIndex((e) => e.value === "medium"));
  const close = () => { setOpen(false); setPicking(false); setShowMore(false); };
  const fit = useMenuFit(ref, open, [picking, showMore, models.length]);
  // 最高档有“升级”的波动动效（CSS），切到别的档位就停。
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    addEventListener("mousedown", onDown);
    return () => removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div
      className="model-wrap"
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          if (picking) setPicking(false);
          else close();
        }
      }}
    >
      <button type="button" className="model" aria-haspopup="menu" aria-expanded={open} onClick={() => { if (open) close(); else { setOpen(true); onOpen(); } }}>
        <span>{modelName}</span>
        {nextModel ? <em title="这一轮剩下的回复仍用旧模型">下一轮生效</em> : null}
        {effortLabel ? <em>{effortLabel}</em> : null}
        <Icon name="down" size={12} />
      </button>
      {!open ? null : picking ? (
        <div className="menu" role="menu" style={fit}>
          <button type="button" className="menu-back" onClick={() => setPicking(false)}><Icon name="back" size={13} />模型</button>
          {(showMore ? list : shown).map((option) => {
            const isDefault = option.value === defaultModel;
            return (
              <button
                type="button"
                key={option.value}
                role="menuitemradio"
                aria-checked={option === current}
                onClick={() => { onChange(option.value); setPicking(false); }}
              >
                <span>
                  <b>{option.displayName}</b>
                  {option.description ? <small>{option.description}</small> : null}
                </span>
                <span className="opt-end">
                  <DefaultStar on={isDefault} title="默认模型" onSet={() => onDefaults({ model: option.value })} />
                  {option === current ? <Icon name="check" size={14} /> : <i className="check-space" />}
                </span>
              </button>
            );
          })}
          {more.length ? (
            <button type="button" className="menu-more" aria-expanded={showMore} onClick={() => setShowMore(!showMore)}>
              <span>{showMore ? "收起" : `更多模型（${more.length}）`}</span>
              <Icon name="down" size={12} />
            </button>
          ) : null}
          <p className="menu-foot"><Icon name="star-fill" size={11} />新会话默认用的模型</p>
        </div>
      ) : (
        <div className="menu effort-card" style={fit}>
          <div className="menu-title">模型</div>
          <button type="button" className="effort-model" onClick={() => setPicking(true)}>
            <span><b>{modelName}</b></span>
            <Icon name="chev" size={12} />
          </button>
          <div className="menu-sep" />
          <div className="effort-head">
            <span className="menu-title">
              推理强度
              {efforts.length ? (
                <DefaultStar on={effort === defaultEffort} title="默认强度" onSet={() => onDefaults({ effort: effort ?? null })} />
              ) : null}
            </span>
            {!efforts.length ? <small>这个模型不支持</small> : effort !== defaultEffort ? (
              <button type="button" className="effort-reset" title={defaultEffort ? "恢复成你设的默认强度" : "恢复成模型的默认强度"} onClick={() => onEffort(defaultEffort)}><Icon name="reset" size={12} />恢复默认</button>
            ) : <small>默认</small>}
          </div>
          {efforts.length ? (
            <div className="effort-body">
              <div className={`effort-slider${effortLabel ? "" : " unset"}${effort === "max" ? " max" : ""}`} style={{ "--pos": efforts.length > 1 ? position / (efforts.length - 1) : 0 } as CSSProperties}>
                <div className="effort-dots" aria-hidden>{efforts.map((e) => <i key={e.value} />)}</div>
                <input
                  type="range"
                  min={0}
                  max={efforts.length - 1}
                  step={1}
                  value={position}
                  aria-label="推理强度"
                  aria-valuetext={effortLabel ?? "默认"}
                  onChange={(event) => onEffort(efforts[Number(event.target.value)].value)}
                  // 点在当前位置上也算选中，没设过强度时第一次点“中”要能生效。
                  onPointerUp={(event) => { if (index < 0) onEffort(efforts[Number(event.currentTarget.value)].value); }}
                />
              </div>
              <div className="effort-ticks">
                {efforts.map((e, i) => (
                  <button type="button" key={e.value} className={i === index ? `on${e.value === "max" ? " max" : ""}` : undefined} onClick={() => onEffort(e.value)}>{e.label}</button>
                ))}
              </div>
              <p className="effort-hint">{index >= 0 ? efforts[index].description : "跟随模型的默认设置"}</p>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function CommandMenu({ commands, selected, onChoose }: { commands: SlashCommand[]; selected: number; onChoose: (command: SlashCommand) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <div className="commands" role="listbox" aria-label="命令" ref={ref}>
      {commands.map((command, i) => (
        <button
          type="button"
          key={command.name}
          role="option"
          aria-selected={i === selected}
          className={i === selected ? "on" : ""}
          // 用 mousedown，不让输入框失去焦点。
          onMouseDown={(event) => { event.preventDefault(); onChoose(command); }}
        >
          <b>/{command.name}{command.argumentHint ? <em> {command.argumentHint}</em> : null}</b>
          {command.description ? <small>{command.description}</small> : null}
        </button>
      ))}
    </div>
  );
}

export function ConfirmDialog({ store, session }: { store: Store; session: Session }) {
  const tasks = runningTasks(session.thread).length;
  return (
    <Modal title={store.archiveAfterStop ? "关闭这个会话？" : "结束这个会话？"} onClose={() => store.cancelStop()}>
      <p className="help first">
        「{session.title}」还在工作{tasks ? `，后台有 ${tasks} 个任务` : ""}。结束后正在执行的操作会被终止，可能留下没做完的改动。
        之后在这个会话里发消息可以接着聊。
      </p>
      <div className="actions end">
        <button className="btn quiet" autoFocus onClick={() => store.cancelStop()}>继续运行</button>
        {store.archiveAfterStop
          ? <button className="btn solid" onClick={() => store.archive(session)}>关闭会话</button>
          : <button className="btn solid" onClick={() => store.stopSession(session)}>结束会话</button>}
      </div>
    </Modal>
  );
}


/** 重命名会话：和 hubd 的限制一致，一行、最多 100 个字。 */
export function RenameDialog({ store, session }: { store: Store; session: Session }) {
  const [title, setTitle] = useState(session.title);
  const value = title.trim();
  const tooLong = [...value].length > 100;
  return (
    <Modal title="重命名会话" onClose={() => store.cancelRename()}>
      <form onSubmit={(event) => { event.preventDefault(); if (value && !tooLong) store.rename(session, value); }}>
        <label className="field">
          <span>标题</span>
          <input autoFocus spellCheck={false} value={title} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setTitle(event.target.value.replace(/[\r\n]+/g, " "))} />
        </label>
        {tooLong ? <p className="help bad" role="status">标题最多 100 个字</p> : null}
        <div className="actions end">
          <button type="button" className="btn quiet" onClick={() => store.cancelRename()}>取消</button>
          <button className="btn solid" disabled={!value || tooLong}>保存</button>
        </div>
      </form>
    </Modal>
  );
}

/** `/resume`：已关闭的会话，按标题或项目名搜索，选中后回到侧边栏并打开。 */
export function ResumeDialog({ store }: { store: Store }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const q = query.trim().toLowerCase();
  const sessions = store.archivedSessions().filter((s) => !q || `${s.title} ${describeCwd(s.cwd).project}`.toLowerCase().includes(q));
  const now = Math.floor(Date.now() / 1000);
  const pick = (session?: Session) => { if (session) store.unarchive(session); };
  return (
    <Modal title="找回已关闭的会话" onClose={() => store.closeResume()}>
      <input
        className="resume-search"
        autoFocus
        placeholder="搜索标题或项目"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setSelected((i) => Math.min(i + 1, sessions.length - 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setSelected((i) => Math.max(i - 1, 0)); }
          else if (event.key === "Enter") { event.preventDefault(); pick(sessions[selected]); }
        }}
      />
      <div className="resume-list" role="listbox">
        {!sessions.length ? <p className="empty">{q ? "没有匹配的会话" : "没有已关闭的会话"}</p> : null}
        {sessions.map((session, index) => (
          <button
            key={session.id}
            role="option"
            aria-selected={index === selected}
            className={`resume-item${index === selected ? " current" : ""}`}
            onMouseEnter={() => setSelected(index)}
            onClick={() => pick(session)}
          >
            <span className="title">{session.title}</span>
            <em>{describeCwd(session.cwd).project || "服务器"}</em>
            <span className="ago">{session.updated ? formatAgo(session.updated, now) : ""}</span>
          </button>
        ))}
      </div>
      <p className="help">关闭超过 7 天没有更新的会话会被自动清理。</p>
    </Modal>
  );
}

// 外观面板：配色、正文字体、字号，选中立即生效。从图标栏的齿轮菜单打开，点外面或按 Esc 关闭。
export function AppearancePanel({ look, onChange, onClose }: { look: Appearance; onChange: (patch: Partial<Appearance>) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 捕获阶段的 pointerdown：点到哪里都收起（同 Dropdown）
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    addEventListener("pointerdown", onDown, true);
    return () => removeEventListener("pointerdown", onDown, true);
  }, [onClose]);
  return (
    <div
      className="look-wrap"
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {(
        <div className="look" role="dialog" aria-label="外观">
          <h4>配色</h4>
          <div className="opts" role="radiogroup" aria-label="配色">
            {THEMES.map((o) => (
              <button type="button" key={o.id} role="radio" aria-checked={look.theme === o.id} onClick={() => onChange({ theme: o.id })}>
                <i
                  className="sw"
                  style={{ background: `linear-gradient(135deg, ${o.swatch[0]} 55%, ${o.swatch[2]} 55%)` }}
                />
                {o.label}
              </button>
            ))}
          </div>
          <h4>正文字体</h4>
          <div className="opts" role="radiogroup" aria-label="正文字体">
            {FONTS.map((o) => (
              <button type="button" key={o.id} role="radio" aria-checked={look.font === o.id} onClick={() => onChange({ font: o.id })}>
                <span className={`aa aa-${o.id}`}>Aa</span>{o.label}
              </button>
            ))}
          </div>
          <h4>字号</h4>
          <div className="opts" role="radiogroup" aria-label="字号">
            {SIZES.map((o) => (
              <button type="button" key={o.id} role="radio" aria-checked={look.size === o.id} onClick={() => onChange({ size: o.id })}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
