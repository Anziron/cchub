// 「设备」配置页（12-12 改版，参考 Tailscale / Raycast / Vercel；12-14 加托管；12-15 右边减负）：左栏是总览、派活记录、托管记录和
// 按设备分组的智能体。主区域默认是总览：一句结论、只列要你处理的事（用户 12-15 定只算三种）、正在做的、“新对话默认开「协同」”
// 一张卡片（12-15 晚由“自动指派”改名，用户定；下面一行进第二层“派活规矩”：规矩和每天上限）。点智能体看详情（AgentDetail.tsx），派活记录在 AgentsLog.tsx，托管记录在 AgentsManaged.tsx。
// 第二层在右边原地打开，顶上的路径能点回去（`Crumbs`）。显示规则在 agentsBrief.ts。
import { Fragment, useEffect, useState } from "react";
import {
  agentFlags, agentName, agentText, DAILY_CAP_MAX, deviceName, groupByDevice, OLD_HUBD, onlineView, parseDailyCap, settingPath, usageRatio,
  type AgentInfo, type QueueItem,
} from "./agents.ts";
import { busyLines, isRunning, overviewHead, todoItems, type Todo } from "./agentsBrief.ts";
import { AgentView, LAYER_TITLES } from "./AgentDetail.tsx";
import { AgentIcon } from "./AgentIcon.tsx";
import { LogView, QueueLines } from "./AgentsLog.tsx";
import { ChangesView } from "./AgentsManaged.tsx";
import { ItemRow, LayerHead, SaveNote, Section, StatusIcon, Switch, useColors } from "./AgentsParts.tsx";
import type { Load } from "./agentsStore.ts";
import { deviceColorVars } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { pageVisible } from "./platform.ts";
import type { Store } from "./store.ts";

/** 开着时多久再读一次待批准（总览“要你处理”的请示）。 */
const APPROVALS_REFRESH = 20_000;

/**
 * 配置页开着：读一次，之后重连时 `store.agents.connected()` 会再读（只在窗口回到前台时不自动读，点“重新读取”）。
 * 待批准另外每 20 秒读一次：终端里派的请示只有这里看得到（客户端认不出它们的派活，不弹通知），别处批了也要跟上。
 */
function useOpen(store: Store): void {
  useEffect(() => {
    store.agents.setOpen(true);
    store.agents.refresh();
    const timer = setInterval(() => { if (pageVisible()) store.agents.readApprovals(); }, APPROVALS_REFRESH);
    return () => {
      clearInterval(timer);
      store.agents.setOpen(false);
    };
  }, [store]);
}

// ---- 左栏 ----

function AgentRow({ store, agent, current }: { store: Store; agent: AgentInfo; current: boolean }) {
  const online = onlineView(agent.online);
  const flags = agentFlags(agent);
  return (
    <button type="button" className={`row ag-row${current ? " current" : ""}${agent.enabled ? "" : " off"}`} title={`${agent.key} · ${online.text} · ${agent.login}`} onClick={() => store.agents.select(agent.key)}>
      <span className="ag-row-icon">
        <AgentIcon kind={agent.exec} size={18} />
        <i className={`dot ${online.dot}`} aria-label={online.text} />
      </span>
      <span className="name">
        <span className="title">{agentName(agent.exec)}</span>
      </span>
      {flags.map((f) => <span key={f.text} className={`ag-flag ${f.tone}`}>{f.text}</span>)}
    </button>
  );
}

/** 设备视图的会话栏：总览、派活记录，下面按设备列执行器（只写名字，模型在详情里；用户 12-15 定）。 */
export function AgentsSide({ store }: { store: Store }) {
  useOpen(store);
  const a = store.agents;
  const data = a.list.data;
  const sel = a.current;
  const groups = groupByDevice(data?.agents ?? []);
  const colors = useColors(store, groups.map((g) => g.device));
  const queued = a.queue.data?.length ?? 0;
  const running = (a.log.data ?? []).filter((r) => isRunning(r, Date.now())).length;
  return (
    <>
      <div className="side-head bot-side-head"><span>设备</span></div>
      {a.unsupported ? <p className="side-warn"><Icon name="alert" size={13} />服务器版本较旧，升级 hubd 后可用</p> : null}
      {data?.settings.broken ? <p className="side-warn"><Icon name="alert" size={13} />登记表读不出来</p> : null}
      <div className="side-scroll">
        <button type="button" className={`row ag-nav${sel === "auto" ? " current" : ""}`} onClick={() => a.select("auto")}>
          <Icon name="grid" size={15} />
          <span className="name">总览</span>
          {data ? <span className={`ag-pill${data.settings.auto ? " on" : ""}`} title={`新对话默认${data.settings.auto ? "开" : "关"}「协同」（每个对话能单独改），今天自动派了 ${data.used_today} / ${data.settings.daily_cap} 次`}>协同{data.settings.auto ? "开" : "关"}</span> : null}
        </button>
        <button type="button" className={`row ag-nav${sel === "log" ? " current" : ""}`} onClick={() => a.select("log")}>
          <Icon name="history" size={15} />
          <span className="name">派活记录</span>
          {running ? <span className="ag-pill busy" title={`${running} 个活在进行`}>{running} 进行</span> : null}
          {queued ? <span className="ag-pill wait" title={`${queued} 个活在排队`}>{queued} 排队</span> : null}
        </button>
        <button type="button" className={`row ag-nav${sel === "changes" ? " current" : ""}`} onClick={() => a.select("changes")}>
          <Icon name="shield" size={15} />
          <span className="name">托管记录</span>
        </button>
        {groups.map((g) => (
          <div key={g.device} className="ag-group">
            <div className="dev-rule" style={deviceColorVars(colors.get(g.device) ?? 0)} role="separator" aria-label={g.device}>
              <span>{deviceName(g.device)}{g.online === false ? <small>离线</small> : null}</span>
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

// ---- 总览 ----

/** 每天上限：数字输入，改了才出“保存”（回车也保存）；填得不对先在本地拦下。 */
function CapField({ store, cap }: { store: Store; cap: number }) {
  const [text, setText] = useState(String(cap));
  const path = settingPath("daily_cap");
  const state = store.agents.saveState(path);
  const parsed = parseDailyCap(text);
  const changed = !(parsed.error === null && parsed.value === cap);
  const save = () => { if (parsed.error === null && changed && !state.saving) store.agents.set(path, parsed.value); };
  return (
    <span className="ag-cap">
      <input
        type="text"
        inputMode="numeric"
        className="ag-input num"
        aria-label="每天上限"
        aria-invalid={parsed.error !== null}
        value={text}
        onChange={(e) => { setText(e.target.value); store.agents.dismissSave(path); }}
        onKeyDown={(e) => { if (e.key === "Enter") save(); }}
      />
      {changed ? <button type="button" className="btn solid small" disabled={parsed.error !== null || state.saving} onClick={save}>保存</button> : null}
      {parsed.error !== null ? <span className="ag-save bad">{parsed.error}</span> : <SaveNote store={store} path={path} />}
    </span>
  );
}

/** 派活规矩的一行：图标、什么活、怎么办。 */
function Rule({ icon, title, text, tone }: { icon: string; title: string; text: string; tone?: "bad" }) {
  return (
    <li className={tone ? `ag-rule ${tone}` : "ag-rule"}>
      <span className="ag-rule-icon"><Icon name={icon} size={14} /></span>
      <b>{title}</b>
      <span>{text}</span>
    </li>
  );
}

/** 总览的第二层“派活规矩”：对话的「协同」开着自动时的规矩、今天按上限派了几次、每天上限。 */
function RulesLayer({ store }: { store: Store }) {
  const data = store.agents.list.data!;
  const { settings } = data;
  const ratio = usageRatio(data.used_today, settings.daily_cap);
  return (
    <>
      <LayerHead title="派活规矩">对话的「协同」开着、自动时，Claude 没点名的活按下面的规矩派。你点名的、「协同」手动选的照常派。</LayerHead>
      <section className="ag-card">
        <ul className="ag-rules">
          <Rule icon="search" title="只读调查" text={`自动派。看额度：任一额度窗口用到 80% 出审批卡片，恢复后接着派；读不到额度的算进每天上限${settings.gate_model ? `；codex 要跑的命令由 ${settings.gate_model} 逐条审` : ""}`} />
          <Rule icon="agents" title="讨论" text="Claude 一次最多问 3 个，算只读；对方只看得到发过去的文字，碰不到项目" />
          <Rule icon="edit" title="改代码" text="每次出审批卡片，你批准了才派" />
          <Rule icon="alert" title="按量计费、暂停中" text="按量计费（API key）的出审批卡片；暂停中的不派，恢复后接着派" />
          <Rule icon="ban" title="碰钱、账号、对外发消息" text="一律不派" tone="bad" />
          <Rule icon="pin" title="你点名或「协同」手动选的" text="照常派；「协同」关着的对话，没点名的都不派" />
        </ul>
      </section>
      <section className="ag-card ag-cap-card">
        <div className="ag-cap-head">
          <div className="ag-setting-text"><b>每天上限</b><small>只管读不到额度的；按 {settings.tz || "服务器"} 时区的一天算，0 到 {DAILY_CAP_MAX}</small></div>
          <CapField key={settings.daily_cap} store={store} cap={settings.daily_cap} />
        </div>
        <div className="ag-usage-line"><span>今天按上限派了</span><b>{data.used_today}</b><span>/ {settings.daily_cap} 次</span></div>
        <span className={`ag-meter${ratio >= 1 ? " full" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={settings.daily_cap} aria-valuenow={data.used_today} aria-label="今天按上限派的次数"><i style={{ width: `${Math.round(ratio * 100)}%` }} /></span>
      </section>
    </>
  );
}

const TODO_ICONS: Record<Todo["kind"], string> = { approval: "bell", request: "bell", agent: "alert", queue: "clock" };

/** 排着等设备上线的活（总览点开“看看”）：一行一个，标题、谁接、什么时候作废。 */
function QueuedItems({ items }: { items: QueueItem[] }) {
  return <div className="ag-todo-more"><QueueLines items={items} /></div>;
}

/**
 * 要你处理的一件事：一句话、小字、按钮（马上恢复、看看、去批准；不是在对话里派的请示就地批准 / 拒绝，同群聊的卡片，
 * 先点的算数）。
 */
function TodoRow({ store, todo }: { store: Store; todo: Todo }) {
  const [open, setOpen] = useState(false);
  const a = store.agents;
  const action = todo.action;
  const undoKey = action.kind === "resume" ? `undo:${action.change}` : "";
  const decision = action.kind === "decide" ? a.decision(action.approval) : null;
  let button = null;
  if (action.kind === "resume") button = <button type="button" className="btn ghost small" disabled={a.saveState(undoKey).saving} onClick={() => a.undo(action.change)}>马上恢复</button>;
  else if (action.kind === "agent") button = <button type="button" className="btn ghost small" onClick={() => a.select(action.agent)}>看看</button>;
  else if (action.kind === "session") button = <button type="button" className="btn solid small" onClick={() => store.select(action.session)}>去批准</button>;
  else if (action.kind === "decide") {
    button = (
      <span className="ag-todo-actions">
        <button type="button" className="btn solid small" disabled={decision?.saving} onClick={() => a.decide(action.approval, "allow")}>批准</button>
        <button type="button" className="btn quiet small" disabled={decision?.saving} onClick={() => a.decide(action.approval, "deny")}>拒绝</button>
      </span>
    );
  } else button = <button type="button" className="btn ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "看看"}</button>;
  return (
    <li className={`ag-todo ag-todo-${todo.kind}`}>
      <div className="ag-todo-line">
        <span className="ag-todo-icon"><Icon name={TODO_ICONS[todo.kind]} size={14} /></span>
        <span className="ag-todo-text">
          <span>{todo.text}</span>
          {todo.hint ? <small>{todo.hint}</small> : null}
          {undoKey ? <SaveNote store={store} path={undoKey} /> : null}
          {decision?.saving ? <small>正在提交…</small> : decision?.error ? <small className="ag-todo-bad">没有提交上：{decision.error}</small> : null}
        </span>
        {button}
      </div>
      {open && action.kind === "queue" ? <QueuedItems items={action.items} /> : null}
    </li>
  );
}

function OverviewView({ store }: { store: Store }) {
  const a = store.agents;
  const data = a.list.data!;
  const { settings } = data;
  const autoPath = settingPath("auto");
  const queue = a.queue.data ?? [];
  const todos = todoItems({ agents: data.agents, devices: data.devices, queue, changes: a.changes.data ?? [], sessions: store.sessions.values(), approvals: a.approvals.data ?? [] });
  const head = overviewHead(todos, data.devices, data.agents);
  const busy = busyLines(a.log.data ?? [], queue, data.devices);
  return (
    <>
      {settings.broken ? (
        <div className="ag-warn" role="alert"><Icon name="alert" size={15} /><span>登记表读不出来：{settings.broken}。先在服务器上修好登记表，这里改的才会生效。</span></div>
      ) : null}
      {data.agents.length ? (
        <div className={`ag-head${head.ok ? " ok" : ""}`}>
          <span className="ag-head-icon"><Icon name={head.ok ? "check" : "alert"} size={18} /></span>
          <div>
            <h2>{head.text}</h2>
            {head.hint ? <small>{head.hint}</small> : null}
          </div>
        </div>
      ) : (
        <div className="ag-card ag-empty"><Icon name="devices" size={20} /><p>登记表里还没有智能体。在服务器上运行 <code>cc-exec detect</code> 后会自动登记。</p></div>
      )}
      {todos.length ? <ul className="ag-card ag-todos">{todos.map((t) => <TodoRow key={t.key} store={store} todo={t} />)}</ul> : null}

      {busy.lines.length ? (
        <Section title={busy.title} plain aside={<button type="button" className="link-btn" onClick={() => a.select("log")}>全部记录</button>}>
          <ul className="ag-card ag-busy">
            {busy.lines.map((l) => (
              <li key={l.key}>
                <StatusIcon status={l.status} />
                <span className="ag-busy-text">{l.text}</span>
                <time>{l.time}</time>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <section className={`ag-card ag-auto-card${settings.auto ? " on" : ""}`}>
        <div className="ag-auto">
          <div className="ag-auto-text">
            <b>新对话默认开「协同」</b>
            <small>{settings.auto ? "开着：新对话里 Claude 能自己派只读的活、找人讨论；每个对话可以在输入框左下角的「协同」里关掉或改成手动" : "关着：新对话的「协同」默认关，要用时在对话里打开，或在消息里点名"}</small>
          </div>
          <Switch on={settings.auto} label="新对话默认开「协同」" disabled={a.saveState(autoPath).saving} onChange={(on) => a.set(autoPath, on)} />
        </div>
        <ItemRow label="派活规矩" value={`每天上限 ${settings.daily_cap} 次`} onOpen={() => a.openLayer("rules")} />
      </section>
      <SaveNote store={store} path={autoPath} />
    </>
  );
}

// ---- 主区域 ----

/** 顶上的路径：设备 / 总览、派活记录、托管记录或“laptop 的 codex” / 第二层；前面的能点回去（用户 12-15 认可）。 */
function Crumbs({ store, agent }: { store: Store; agent: AgentInfo | undefined }) {
  const a = store.agents;
  const sel = a.current;
  const layer = a.layer;
  const page = agent ? agentText(agent.key) : sel === "log" ? "派活记录" : sel === "changes" ? "托管记录" : "总览";
  const layerTitle = layer ? ((agent ? LAYER_TITLES[layer] : layer === "rules" ? "派活规矩" : undefined) ?? layer) : null;
  const parts: { label: string; go?: () => void }[] = [
    { label: "设备", go: sel !== "auto" || layer ? () => a.select("auto") : undefined },
    { label: page, go: layer ? () => a.closeLayer() : undefined },
    ...(layerTitle ? [{ label: layerTitle }] : []),
  ];
  return (
    <nav className="crumb ag-crumb" aria-label="位置">
      {parts.map((p, i) => (
        <Fragment key={p.label}>
          {i ? <span className="ag-crumb-sep" aria-hidden="true">/</span> : null}
          {p.go ? <button type="button" className="ag-crumb-link" onClick={p.go}>{p.label}</button> : i === parts.length - 1 ? <b aria-current="page">{p.label}</b> : <span className="ag-crumb-here">{p.label}</span>}
        </Fragment>
      ))}
    </nav>
  );
}

/** 整页的状态：旧 hubd、读取中、读取失败；有内容时返回 null。 */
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
  return (
    <>
      <header className="top">
        <button className="icon drawer-open" aria-label="设备列表" onClick={() => store.openDrawer()}><Icon name="back" /></button>
        <Crumbs store={store} agent={agent} />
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
                  {sel === "log" ? <LogView store={store} /> : sel === "changes" ? <ChangesView store={store} /> : agent ? <AgentView store={store} agent={agent} /> : a.layer === "rules" ? <RulesLayer store={store} /> : <OverviewView store={store} />}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
