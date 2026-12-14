// 「设备」配置页（12-12 改版，参考 Tailscale / Raycast / Vercel；12-14 加托管）：左栏是总览、派活记录、托管记录和按设备分组的执行器；
// 主区域默认是总览（自动指派、派活规矩、各设备、进行中和排队），点执行器看详情（AgentDetail.tsx），派活记录在 AgentsLog.tsx，
// 托管记录在 AgentsManaged.tsx。
import { useEffect, useState } from "react";
import {
  agentFlags, DAILY_CAP_MAX, defaultsText, deviceCards, deviceName, groupByDevice, OLD_HUBD, onlineView, parseDailyCap, settingPath, usageRatio,
  type AgentInfo, type DeviceCard as DeviceCardData,
} from "./agents.ts";
import { AgentView } from "./AgentDetail.tsx";
import { LogView, QueueList, RecordList } from "./AgentsLog.tsx";
import { ChangesView } from "./AgentsManaged.tsx";
import { SaveNote, Section, Switch, useColors } from "./AgentsParts.tsx";
import type { Load } from "./agentsStore.ts";
import { deviceColorVars } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { probeText } from "./managed.ts";
import type { Store } from "./store.ts";

/** 配置页开着：读一次，之后重连时 `store.agents.connected()` 会再读（只在窗口回到前台时不自动读，点“重新读取”）。 */
function useOpen(store: Store): void {
  useEffect(() => {
    store.agents.setOpen(true);
    store.agents.refresh();
    return () => store.agents.setOpen(false);
  }, [store]);
}

// ---- 左栏 ----

function AgentRow({ store, agent, current }: { store: Store; agent: AgentInfo; current: boolean }) {
  const online = onlineView(agent.online);
  const flags = agentFlags(agent);
  return (
    <button type="button" className={`row ag-row${current ? " current" : ""}${agent.enabled ? "" : " off"}`} title={`${agent.key} · ${online.text} · ${agent.login}`} onClick={() => store.agents.select(agent.key)}>
      <i className={`dot ${online.dot}`} aria-label={online.text} />
      <span className="name">
        <span className="title">{agent.exec}</span>
        <small>{defaultsText(agent)}</small>
      </span>
      {flags.map((f) => <span key={f.text} className={`ag-flag ${f.tone}`}>{f.text}</span>)}
    </button>
  );
}

/** 设备视图的会话栏：总览、派活记录，下面按设备列执行器（两行：名字、默认模型和强度）。 */
export function AgentsSide({ store }: { store: Store }) {
  useOpen(store);
  const a = store.agents;
  const data = a.list.data;
  const sel = a.current;
  const groups = groupByDevice(data?.agents ?? []);
  const colors = useColors(store, groups.map((g) => g.device));
  const queued = a.queue.data?.length ?? 0;
  const running = (a.log.data ?? []).filter((r) => r.status === "started").length;
  return (
    <>
      <div className="side-head bot-side-head"><span>设备</span></div>
      {a.unsupported ? <p className="side-warn"><Icon name="alert" size={13} />服务器版本较旧，升级 hubd 后可用</p> : null}
      {data?.settings.broken ? <p className="side-warn"><Icon name="alert" size={13} />登记表读不出来</p> : null}
      <div className="side-scroll">
        <button type="button" className={`row ag-nav${sel === "auto" ? " current" : ""}`} onClick={() => a.select("auto")}>
          <Icon name="grid" size={15} />
          <span className="name">总览</span>
          {data ? <span className={`ag-pill${data.settings.auto ? " on" : ""}`} title={`自动指派${data.settings.auto ? "开着" : "关着"}，今天自动派了 ${data.used_today} / ${data.settings.daily_cap} 次`}>自动{data.settings.auto ? "开" : "关"}</span> : null}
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

/** 总览里的一台设备：名字（设备颜色）、在线状态、上次探测，下面是它的执行器，点了看详情。 */
function DeviceCard({ store, group, color }: { store: Store; group: DeviceCardData; color: number }) {
  const online = onlineView(group.online);
  const probe = group.info ? probeText(group.info) : null;
  return (
    <div className="ag-device" style={deviceColorVars(color)}>
      <div className="ag-device-head">
        <span className="ag-dev"><Icon name="devices" size={13} />{deviceName(group.device)}</span>
        <span className={`ag-device-state${online.dot ? ` ${online.dot}` : ""}`}><i className={`dot ${online.dot}`} />{online.text === "不知道" ? "状态不知道" : online.text}</span>
      </div>
      {probe ? <div className={`ag-device-probe tone-${probe.tone}`} title={probe.text}>{probe.text}</div> : null}
      {!group.agents.length ? <p className="ag-device-none">没发现执行器</p> : null}
      {group.agents.map((agent) => {
        const flags = agentFlags(agent);
        return (
          <button type="button" key={agent.key} className={`ag-device-row${agent.enabled ? "" : " off"}`} onClick={() => store.agents.select(agent.key)}>
            <span className="ag-device-name">
              <b>{agent.exec}</b>
              <small className={flags.some((f) => f.tone === "bad") ? "tone-bad" : undefined}>{flags.length ? flags.map((f) => f.text).join(" · ") : defaultsText(agent)}</small>
            </span>
            <span className="ag-device-count" title="近 30 天派活次数">{agent.stats.total ? `${agent.stats.total} 次` : "没派过"}</span>
            <Icon name="chev" size={12} />
          </button>
        );
      })}
    </div>
  );
}

function OverviewView({ store }: { store: Store }) {
  const a = store.agents;
  const data = a.list.data!;
  const { settings } = data;
  const autoPath = settingPath("auto");
  const groups = deviceCards(data.agents, data.devices);
  const colors = useColors(store, groups.map((g) => g.device));
  const running = (a.log.data ?? []).filter((r) => r.status === "started");
  const queue = a.queue.data ?? [];
  const ratio = usageRatio(data.used_today, settings.daily_cap);
  return (
    <>
      {settings.broken ? (
        <div className="ag-warn" role="alert"><Icon name="alert" size={15} /><span>登记表读不出来：{settings.broken}。先在服务器上修好登记表，这里改的才会生效。</span></div>
      ) : null}
      <section className={`ag-card ag-auto${settings.auto ? " on" : ""}`}>
        <div className="ag-auto-head">
          <div className="ag-auto-text">
            <h2>自动指派</h2>
            <p>{settings.auto ? "已开：只读调查会自动派给登记的执行器" : "已关：只在你点名或「协同」里指定时才派"}</p>
          </div>
          <Switch on={settings.auto} label="自动指派" disabled={a.saveState(autoPath).saving} onChange={(on) => a.set(autoPath, on)} />
        </div>
        <SaveNote store={store} path={autoPath} />
        <div className="ag-auto-usage">
          <div className="ag-usage-line"><span>今天按上限自动派了</span><b>{data.used_today}</b><span>/ {settings.daily_cap} 次</span></div>
          <span className={`ag-meter${ratio >= 1 ? " full" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={settings.daily_cap} aria-valuenow={data.used_today} aria-label="今天自动派的次数"><i style={{ width: `${Math.round(ratio * 100)}%` }} /></span>
        </div>
        <div className="ag-auto-cap">
          <div className="ag-setting-text"><b>每天上限</b><small>只管读不到额度的（如 Cursor）；按 {settings.tz || "服务器"} 时区的一天算，0 到 {DAILY_CAP_MAX}</small></div>
          <CapField key={settings.daily_cap} store={store} cap={settings.daily_cap} />
        </div>
      </section>

      <Section title="开着时怎么派">
        <ul className="ag-rules">
          <Rule icon="search" title="只读调查" text={`自动派。看额度：任一额度窗口用到 80% 出审批卡片，恢复后接着派；读不到额度的算进每天上限${settings.gate_model ? `；codex 要跑的命令由 ${settings.gate_model} 逐条审` : ""}`} />
          <Rule icon="agents" title="讨论" text="Claude 一次最多问 3 个，算只读；对方只看得到发过去的文字，碰不到项目" />
          <Rule icon="edit" title="改代码" text="每次出审批卡片，你批准了才派" />
          <Rule icon="alert" title="按量计费（API key）、暂停中" text="按量计费的出审批卡片；暂停中的不派，恢复后接着派" />
          <Rule icon="ban" title="碰钱、账号、对外发消息" text="一律不派" tone="bad" />
          <Rule icon="pin" title="你点名或「协同」只用某一个" text="照常派，不受这个开关影响；「协同」选了“不找”的对话，没点名的都不派" />
        </ul>
      </Section>

      <Section title="设备" plain aside={groups.length ? `${groups.length} 台，${data.agents.length} 个执行器` : undefined}>
        {groups.length ? (
          <div className="ag-devices">
            {groups.map((g) => <DeviceCard key={g.device} store={store} group={g} color={colors.get(g.device) ?? 0} />)}
          </div>
        ) : (
          <div className="ag-card ag-empty"><Icon name="devices" size={20} /><p>登记表里还没有执行器。在服务器上运行 <code>cc-exec detect</code> 后会自动登记。</p></div>
        )}
      </Section>

      {running.length || queue.length ? (
        <Section title="进行中和排队" plain aside={<button type="button" className="link-btn" onClick={() => a.select("log")}>全部记录</button>}>
          {queue.length ? <div className="ag-card ag-card-list"><QueueList items={queue} /></div> : null}
          {running.length ? <RecordList store={store} records={running} /> : null}
        </Section>
      ) : null}
    </>
  );
}

// ---- 主区域 ----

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
        <div className="crumb ag-crumb">
          {agent ? <><span className="proj">{deviceName(agent.device)}</span><span className="sep">/</span><b>{agent.exec}</b></> : <b>{sel === "log" ? "派活记录" : sel === "changes" ? "托管记录" : "总览"}</b>}
        </div>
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
                  {sel === "log" ? <LogView store={store} /> : sel === "changes" ? <ChangesView store={store} /> : agent ? <AgentView store={store} agent={agent} /> : <OverviewView store={store} />}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
