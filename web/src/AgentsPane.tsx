import { useEffect, useState, type ReactNode } from "react";
import {
  agentFlags,
  agentPath,
  costText,
  defaultChoice,
  durationText,
  effortOptions,
  expiryText,
  groupByDevice,
  modeText,
  modelOptions,
  notesLength,
  notesProblem,
  OLD_HUBD,
  NOTES_MAX,
  onlineView,
  originText,
  parseDailyCap,
  recordsOf,
  reviewText,
  reviewTone,
  settingPath,
  statsText,
  statusText,
  statusTone,
  taskTitle,
  usedText,
  whenText,
  DAILY_CAP_MAX,
  type AgentInfo,
  type LogRecord,
  type QueueItem,
} from "./agents.ts";
import type { Load } from "./agentsStore.ts";
import { assignDeviceColors } from "./sidebar.ts";
import { deviceColorMap, deviceColorVars } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";
import type { Store } from "./store.ts";

/** 设备颜色：先按会话栏同一套分配（颜色不跟着页面跳），登记表里有而会话里没有的设备按名字补。 */
function useColors(store: Store, devices: string[]): Map<string, number> {
  const base = deviceColorMap(store);
  const missing = devices.filter((d) => !base.has(d));
  return missing.length ? assignDeviceColors([...base.keys(), ...devices]) : base;
}

/** 配置页开着：读一次，之后重连时 `store.agents.connected()` 会再读（只在窗口回到前台时不自动读，点“重新读取”）。 */
function useOpen(store: Store): void {
  useEffect(() => {
    store.agents.setOpen(true);
    store.agents.refresh();
    return () => store.agents.setOpen(false);
  }, [store]);
}

// ---- 小零件 ----

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`ag-switch${on ? " on" : ""}`} disabled={disabled} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

/** 某个路径的保存状态：保存中、失败原因（就近显示，可以关掉）。 */
function SaveNote({ store, path }: { store: Store; path: string }) {
  const state = store.agents.saveState(path);
  if (state.saving) return <span className="ag-save" role="status">保存中…</span>;
  if (state.error) {
    return (
      <span className="ag-save bad" role="alert">
        {state.error}
        <button type="button" onClick={() => store.agents.dismissSave(path)}>知道了</button>
      </span>
    );
  }
  return null;
}

function Tag({ tone = "muted", children }: { tone?: string; children: ReactNode }) {
  return <span className={`ag-tag ${tone}`}>{children}</span>;
}

/** 一块内容：小标题 + 内容。 */
function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="ag-section">
      <h3>{title}{hint ? <small>{hint}</small> : null}</h3>
      {children}
    </section>
  );
}

/** 一行设置：左边名字和说明，右边控件。 */
function Setting({ label, note, children, wide }: { label: string; note?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`ag-setting${wide ? " wide" : ""}`}>
      <div className="ag-setting-text"><b>{label}</b>{note ? <small>{note}</small> : null}</div>
      <div className="ag-setting-ctl">{children}</div>
    </div>
  );
}

// ---- 会话栏 ----

function AgentRow({ store, agent, current }: { store: Store; agent: AgentInfo; current: boolean }) {
  const online = onlineView(agent.online);
  const flags = agentFlags(agent);
  return (
    <button type="button" className={`row ag-row${current ? " current" : ""}${agent.enabled ? "" : " off"}`} title={`${agent.key} · ${online.text} · ${agent.login}`} onClick={() => store.agents.select(agent.key)}>
      <i className={`dot ${online.dot}`} aria-label={online.text} />
      <span className="name">{agent.exec}</span>
      {flags.map((f) => <span key={f.text} className={`ag-flag ${f.tone}`}>{f.text}</span>)}
    </button>
  );
}

/** 设备视图的会话栏：自动指派、派活记录，下面按设备列执行器。 */
export function AgentsSide({ store }: { store: Store }) {
  useOpen(store);
  const a = store.agents;
  const data = a.list.data;
  const sel = a.current;
  const groups = groupByDevice(data?.agents ?? []);
  const colors = useColors(store, groups.map((g) => g.device));
  const queued = a.queue.data?.length ?? 0;
  const records = a.log.data?.length;
  return (
    <>
      <div className="side-head bot-side-head"><span>设备</span></div>
      {a.unsupported ? <p className="side-warn"><Icon name="alert" size={13} />服务器版本较旧，升级 hubd 后可用</p> : null}
      {data?.settings.broken ? <p className="side-warn"><Icon name="alert" size={13} />登记表读不出来</p> : null}
      <div className="side-scroll">
        <button type="button" className={`row ag-top${sel === "auto" ? " current" : ""}`} onClick={() => a.select("auto")}>
          <span className="name">
            <span className="title">自动指派</span>
            <small>{data ? usedText(data.used_today, data.settings.daily_cap) : "—"}</small>
          </span>
          {data ? <span className={`ag-pill${data.settings.auto ? " on" : ""}`}>{data.settings.auto ? "开" : "关"}</span> : null}
        </button>
        <button type="button" className={`row ag-top${sel === "log" ? " current" : ""}`} onClick={() => a.select("log")}>
          <span className="name">
            <span className="title">派活记录</span>
            <small>{records === undefined ? "—" : `${records} 条${queued ? ` · 排队 ${queued}` : ""}`}</small>
          </span>
          {queued ? <span className="ag-pill wait" title={`${queued} 个活在排队`}>{queued}</span> : null}
        </button>
        {groups.map((g) => (
          <div key={g.device} className="ag-group">
            <div className="dev-rule" style={deviceColorVars(colors.get(g.device) ?? 0)} role="separator" aria-label={g.device}>
              <span>{g.device}{g.online === false ? <small>离线</small> : null}</span>
            </div>
            {g.agents.map((agent) => <AgentRow key={agent.key} store={store} agent={agent} current={sel === agent.key} />)}
          </div>
        ))}
        {data && !data.agents.length ? <p className="side-empty">还没有登记执行器。</p> : null}
        {!data && !a.unsupported ? <p className="side-empty">{a.list.error ? "读取失败，见右边。" : store.connection === "connected" ? "正在读取…" : "正在连接服务器…"}</p> : null}
      </div>
    </>
  );
}

// ---- 自动指派 ----

/** 每天上限：数字输入加保存按钮；填得不对先在本地拦下。 */
function CapField({ store, cap }: { store: Store; cap: number }) {
  const [text, setText] = useState(String(cap));
  const path = settingPath("daily_cap");
  const state = store.agents.saveState(path);
  const parsed = parseDailyCap(text);
  const unchanged = parsed.error === null && parsed.value === cap;
  return (
    <div className="ag-cap">
      <div className="ag-inline">
        <input
          type="text"
          inputMode="numeric"
          className="ag-input num"
          aria-label="每天上限"
          aria-invalid={parsed.error !== null}
          value={text}
          onChange={(e) => { setText(e.target.value); store.agents.dismissSave(path); }}
          onKeyDown={(e) => { if (e.key === "Enter" && parsed.error === null && !unchanged && !state.saving) store.agents.set(path, parsed.value); }}
        />
        <button type="button" className="btn solid" disabled={parsed.error !== null || unchanged || state.saving} onClick={() => { if (parsed.error === null) store.agents.set(path, parsed.value); }}>保存</button>
      </div>
      {parsed.error !== null ? <span className="ag-save bad">{parsed.error}</span> : <SaveNote store={store} path={path} />}
    </div>
  );
}

function AutoView({ store }: { store: Store }) {
  const data = store.agents.list.data!;
  const { settings } = data;
  const autoPath = settingPath("auto");
  return (
    <>
      {settings.broken ? (
        <div className="ag-warn" role="alert"><Icon name="alert" size={15} /><span>登记表读不出来：{settings.broken}。先在服务器上修好登记表，这里改的才会生效。</span></div>
      ) : null}
      <p className="ag-help">
        开着时，只读调查会自动派给登记的执行器，每天有次数上限；要改代码的每次都出审批卡片，等你批准才派；碰钱、账号、对外发消息的一律不派。
        你在对话里点名的执行器，和输入框「协同」里指定的执行器，不受这个总开关影响。
      </p>
      <Section title="自动指派">
        <Setting label="总开关" note={settings.auto ? "已开：只读调查会自动派" : "已关：只在你点名或「协同」里指定时才派"}>
          <Switch on={settings.auto} label="自动指派" disabled={store.agents.saveState(autoPath).saving} onChange={(on) => store.agents.set(autoPath, on)} />
          <SaveNote store={store} path={autoPath} />
        </Setting>
        <Setting label="每天上限" note={`自动派的次数，0 到 ${DAILY_CAP_MAX}；按 ${settings.tz || "服务器"} 时区的一天算`}>
          <CapField key={settings.daily_cap} store={store} cap={settings.daily_cap} />
        </Setting>
        <Setting label="今天已用" note="只算自动派的">
          <span className="ag-value">{data.used_today} / {settings.daily_cap} 次</span>
        </Setting>
        {settings.gate_model ? <Setting label="审命令用的模型" note="只读派活时逐条审 codex 要跑的命令；这里只能看"><span className="ag-value mono">{settings.gate_model}</span></Setting> : null}
      </Section>
    </>
  );
}

// ---- 派活记录 ----

function RecordRow({ r, open, onToggle, showAgent = true }: { r: LogRecord; open: boolean; onToggle: () => void; showAgent?: boolean }) {
  const review = reviewText(r.review);
  const meta = [whenText(r.at), showAgent ? r.agent : "", r.task_type ?? "", durationText(r.duration_s), originText(r.origin)].filter(Boolean);
  return (
    <li className={`ag-rec${open ? " open" : ""}`}>
      <button type="button" className="ag-rec-head" aria-expanded={open} onClick={onToggle}>
        <Icon name="chev" size={12} className="chev" />
        <span className="ag-rec-main">
          <span className="ag-rec-title">{taskTitle(r)}</span>
          <span className="ag-rec-meta">{meta.map((m) => <span key={m}>{m}</span>)}</span>
        </span>
        <span className="ag-rec-tags">
          {review ? <Tag tone={reviewTone(r.review)}>{review}</Tag> : null}
          <Tag tone={statusTone(r.status)}>{statusText(r.status)}</Tag>
        </span>
      </button>
      {open ? <RecordBody r={r} /> : null}
    </li>
  );
}

function RecordBody({ r }: { r: LogRecord }) {
  const facts: [string, string][] = [
    ["执行器", r.agent],
    ["模型", defaultChoice(r.model ?? "")],
    ["强度", defaultChoice(r.effort ?? "")],
    ["模式", modeText(r.mode)],
    ["耗时", durationText(r.duration_s)],
    ["费用", costText(r.cost_usd)],
    ["项目", r.project ?? ""],
    ["来源", originText(r.origin)],
    ["编号", r.id],
  ];
  return (
    <div className="ag-rec-body">
      <dl className="ag-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {r.review_note ? <p className="ag-review-note"><b>{reviewText(r.review) || "审查说明"}：</b>{r.review_note}</p> : null}
      <h4>结论</h4>
      {r.summary ? <Markdown text={r.summary} /> : <p className="ag-none">没有结论（{r.status === "started" ? "还在进行中" : "没有记录"}）。</p>}
    </div>
  );
}

function RecordList({ records, showAgent = true }: { records: LogRecord[]; showAgent?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="ag-recs">
      {records.map((r) => <RecordRow key={r.id} r={r} showAgent={showAgent} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />)}
    </ul>
  );
}

function QueueList({ items }: { items: QueueItem[] }) {
  return (
    <ul className="ag-queue">
      {items.map((q) => {
        const expiry = expiryText(q);
        return (
          <li key={q.id}>
            <span className="ag-rec-title">{q.title || q.id}</span>
            <span className="ag-rec-meta">
              <span>{q.agent}</span>
              {q.mode ? <span>{modeText(q.mode)}</span> : null}
              {q.at ? <span>{whenText(q.at)} 排上</span> : null}
              {originText(q.origin) ? <span>{originText(q.origin)}</span> : null}
              <span>{q.online === false ? "设备离线，等它回来再派" : "设备在线"}</span>
            </span>
            {expiry ? <Tag tone={q.expired ? "bad" : "wait"}>{expiry}</Tag> : null}
          </li>
        );
      })}
    </ul>
  );
}

function LogView({ store }: { store: Store }) {
  const { log, queue } = store.agents;
  const items = queue.data ?? [];
  return (
    <>
      {queue.error && !queue.loading ? <p className="ag-save bad">排队的活没读出来：{queue.error}</p> : null}
      {items.length ? (
        <Section title="排队中" hint="设备离线时排着的活，设备回来后自动派">
          <QueueList items={items} />
        </Section>
      ) : null}
      <Section title="记录" hint={log.data ? `最近 ${log.data.length} 条，新的在前` : undefined}>
        {log.error && !log.loading ? <p className="ag-save bad">派活记录没读出来：{log.error}</p> : null}
        {log.data?.length ? <RecordList records={log.data} /> : log.data ? <p className="ag-none">还没有派过活。</p> : <p className="ag-none">{log.loading ? "正在读取…" : ""}</p>}
      </Section>
    </>
  );
}

// ---- 某个执行器 ----

function Select({ value, options, label, disabled, onChange }: { value: string; options: { value: string; label: string }[]; label: string; disabled?: boolean; onChange: (value: string) => void }) {
  return (
    <select className="ag-select" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** 说明：多行输入加保存；超长在本地拦下。 */
function NotesField({ store, agent }: { store: Store; agent: AgentInfo }) {
  const [text, setText] = useState(agent.notes);
  const path = agentPath(agent.key, "notes");
  const state = store.agents.saveState(path);
  const problem = notesProblem(text);
  const unchanged = text === agent.notes;
  return (
    <div className="ag-notes">
      <textarea
        className="ag-input"
        aria-label="说明"
        rows={4}
        placeholder="这个执行器适合干什么、有什么脾气（自动指派时会参考）"
        value={text}
        onChange={(e) => { setText(e.target.value); store.agents.dismissSave(path); }}
      />
      <div className="ag-notes-foot">
        <span className={`ag-count${problem ? " bad" : ""}`}>{notesLength(text)} / {NOTES_MAX}</span>
        {problem ? <span className="ag-save bad">{problem}</span> : <SaveNote store={store} path={path} />}
        <button type="button" className="btn solid" disabled={!!problem || unchanged || state.saving} onClick={() => store.agents.set(path, text)}>保存</button>
      </div>
    </div>
  );
}

function AgentView({ store, agent }: { store: Store; agent: AgentInfo }) {
  const online = onlineView(agent.online);
  const recent = recordsOf(store.agents.log.data ?? [], agent.key);
  const enabledPath = agentPath(agent.key, "enabled");
  const modelPath = agentPath(agent.key, "model");
  const effortPath = agentPath(agent.key, "effort");
  const login = agent.login;
  return (
    <>
      <div className="ag-facts-line">
        <span><i className={`dot ${online.dot}`} />{online.text}</span>
        <span>设备 {agent.device}</span>
        <span>种类 {agent.exec}</span>
        <span className={login === "未登录" || login === "未安装" ? "bad" : ""}>{login}</span>
      </div>
      <Section title="设置">
        <Setting label="启用" note={agent.enabled ? "可以派活给它" : "已停用：自动指派和点名都不会用它"}>
          <Switch on={agent.enabled} label={`启用 ${agent.key}`} disabled={store.agents.saveState(enabledPath).saving} onChange={(on) => store.agents.set(enabledPath, on)} />
          <SaveNote store={store} path={enabledPath} />
        </Setting>
        <Setting label="默认模型" note="没有指定时用它">
          <Select value={agent.model} label="默认模型" options={modelOptions(agent)} disabled={store.agents.saveState(modelPath).saving} onChange={(v) => store.agents.set(modelPath, v)} />
          <SaveNote store={store} path={modelPath} />
        </Setting>
        <Setting label="默认强度" note="推理强度">
          <Select value={agent.effort} label="默认强度" options={effortOptions(agent)} disabled={store.agents.saveState(effortPath).saving} onChange={(v) => store.agents.set(effortPath, v)} />
          <SaveNote store={store} path={effortPath} />
        </Setting>
        <Setting label="说明" note="手写的，自动指派时参考" wide>
          <NotesField key={agent.notes} store={store} agent={agent} />
        </Setting>
      </Section>
      <Section title="模型" hint="各自擅长什么；这里只能看，在服务器上用 cc-agents 改">
        {agent.models.length ? (
          <ul className="ag-models">
            {agent.models.map((m) => <li key={m.id}><code>{m.id}</code><span>{m.notes || "没有说明"}</span></li>)}
          </ul>
        ) : <p className="ag-none">没有检测到模型列表。</p>}
      </Section>
      <Section title="近 30 天">
        <p className="ag-value">{statsText(agent.stats)}</p>
        {agent.scratch ? <p className="ag-scratch"><span>临时目录（公开仓库用）</span><code>{agent.scratch}</code></p> : null}
      </Section>
      <Section title="最近的派活">
        {recent.length ? <RecordList records={recent} showAgent={false} /> : <p className="ag-none">{store.agents.log.data ? "没有派过活。" : "正在读取…"}</p>}
        {recent.length ? <button type="button" className="btn quiet ag-more" onClick={() => store.agents.select("log")}>全部派活记录</button> : null}
      </Section>
    </>
  );
}

// ---- 主区域 ----

function title(sel: string): string {
  return sel === "auto" ? "自动指派" : sel === "log" ? "派活记录" : sel;
}

/** 整页的状态：旧 hubd、读取中、读取失败、登记表为空；有内容时返回 null。 */
function statusBlock({ store, list }: { store: Store; list: Load<unknown> }) {
  const a = store.agents;
  if (a.unsupported) {
    return <div className="ag-state"><Icon name="alert" size={26} /><p>{OLD_HUBD}</p></div>;
  }
  if (list.error && !list.data) {
    return (
      <div className="ag-state bad" role="alert">
        <Icon name="alert" size={26} />
        <p>读取登记表失败：{list.error}</p>
        <button type="button" className="btn ghost" onClick={() => a.refresh()}>重新读取</button>
      </div>
    );
  }
  if (!list.data) return <div className="ag-state"><p>{store.connection === "connected" ? "正在读取…" : "正在连接服务器…"}</p></div>;
  return null;
}

export function AgentsMain({ store }: { store: Store }) {
  const a = store.agents;
  const conn = store.connection;
  const sel = a.current;
  const data = a.list.data;
  const blocked = statusBlock({ store, list: a.list });
  const agent = data?.agents.find((x) => x.key === sel);
  const empty = !!data && !data.agents.length && !data.settings.broken;
  return (
    <>
      <header className="top">
        <button className="icon drawer-open" aria-label="设备列表" onClick={() => store.openDrawer()}><Icon name="back" /></button>
        <div className="crumb"><b>{title(sel)}</b>{agent ? <span className="ag-crumb-dev">{agent.device}</span> : null}</div>
        <div className="top-right">
          <button type="button" className="icon" aria-label="重新读取" title="重新读取" disabled={a.unsupported || a.list.loading} onClick={() => a.refresh()}>
            <Icon name="reset" size={15} className={a.list.loading ? "spin" : undefined} />
          </button>
        </div>
      </header>
      {conn === "disconnected" || (conn === "connecting" && store.url) ? (
        <div className="notice on"><Icon name="alert" /><span>与服务器的连接已断开。正在重连…</span></div>
      ) : null}
      <div className="body">
        <div className="chat">
          <div className="ag-scroll">
            <div className="ag-column">
              {blocked ?? (
                <>
                  {a.list.error ? (
                    <div className="ag-warn" role="alert"><Icon name="alert" size={15} /><span>重新读取失败，显示的是上一次的内容：{a.list.error}</span><button type="button" onClick={() => a.refresh()}>重新读取</button></div>
                  ) : null}
                  {empty && sel !== "log" ? (
                    <div className="ag-state"><Icon name="devices" size={26} /><p>登记表里还没有执行器。</p><p className="ag-sub">在服务器上运行 <code>cc-exec detect</code> 后会自动登记。</p></div>
                  ) : sel === "log" ? <LogView store={store} /> : agent ? <AgentView store={store} agent={agent} /> : <AutoView store={store} />}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
