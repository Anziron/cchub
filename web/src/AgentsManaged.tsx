// 「设备」页里托管相关的部分（托管轮 3，12-15 减负）：托管记录页和列表（撤销）、额度条、暂停横幅、第二层里“托管着 / 你改过”的一句话（交回托管）。
// 显示规则在 managed.ts；改登记表都经 store.agents（undo / unlock，服务器校验），保存状态就近显示（SaveNote）。
import { useState } from "react";
import { agoText, clockText, dayGroups, whenText, type AgentInfo, type Change } from "./agents.ts";
import { SaveNote, Section, Tag } from "./AgentsParts.tsx";
import { Icon } from "./Icon.tsx";
import {
  changeFilters, changeView, filterChanges, managedMark, pauseChange, pauseView, QUOTA_LIMIT, quotaView, undoState,
  type ChangeFilter, type ManagedField,
} from "./managed.ts";
import type { Store } from "./store.ts";

// ---- 托管 / 手动（第二层） ----

/**
 * 第二层里一句话说清这一项归谁管：托管着的写托管怎么管它；手动改过的（锁定）写“你改过”并给“交回托管”。
 * 第一层只标手动改过的（用户 12-15 定），托管着的不标。
 */
export function ManagedNote({ store, agent, field }: { store: Store; agent: AgentInfo; field: ManagedField }) {
  const mark = managedMark(agent, field);
  if (!mark) return null;
  const key = `unlock:${agent.key}.${field}`;
  const saving = store.agents.saveState(key).saving;
  return (
    <div className={`ag-managed${mark.managed ? "" : " manual"}`}>
      <Icon name={mark.managed ? "shield" : "edit"} size={13} />
      <span>{mark.managed ? `托管着：${mark.hint}` : `${mark.label}：${mark.hint}`}</span>
      {mark.unlock ? <button type="button" className="btn ghost small" disabled={saving} onClick={() => store.agents.unlock(agent.key, field)}>交回托管</button> : null}
      <SaveNote store={store} path={key} />
    </div>
  );
}

// ---- 暂停横幅 ----

/** 暂停中：原因、什么时候恢复；连续失败的给“马上恢复”（撤销设下暂停的那条托管改动）。 */
export function PauseBanner({ store, agent }: { store: Store; agent: AgentInfo }) {
  const view = pauseView(agent.pause);
  if (!view || !agent.pause) return null;
  const change = view.canResume ? pauseChange(store.agents.changes.data ?? [], agent) : null;
  const key = change ? `undo:${change}` : "";
  return (
    <div className="ag-pause" role="status">
      <Icon name="clock" size={15} />
      <div className="ag-pause-text">
        <b>{view.title}</b>
        <span>{agent.pause.reason}</span>
        {view.back || agent.pause.at ? <small>{[agent.pause.at ? `${whenText(agent.pause.at)} 停的` : "", view.back].filter(Boolean).join("，")}</small> : null}
        {key ? <SaveNote store={store} path={key} /> : null}
      </div>
      {change ? <button type="button" className="btn ghost small" disabled={store.agents.saveState(key).saving} onClick={() => store.agents.undo(change)}>马上恢复</button> : null}
    </div>
  );
}

// ---- 额度条 ----

/** 额度条（详情第一层，在额度一句话下面）：每个窗口一条，竖线是自动派的上限 80%；恢复时间在悬停说明里。 */
export function QuotaBars({ agent }: { agent: AgentInfo }) {
  const view = quotaView(agent);
  if (!view.bars.length) return null;
  return (
    <div className="ag-quota">
      {view.bars.map((b) => (
        <div key={b.name} className={`ag-quota-row ${b.tone}`} title={[b.reset, `自动派最多用到 ${QUOTA_LIMIT}%（竖线）`].filter(Boolean).join("；")}>
          <span className="ag-quota-name">{b.name}</span>
          <span className="ag-quota-bar" role="meter" aria-label={`${b.name}额度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(b.used)}>
            <i style={{ width: `${Math.max(0, Math.min(100, b.used))}%` }} />
            <em aria-hidden="true" />
          </span>
          <span className="ag-quota-num">{Math.round(b.used)}%</span>
        </div>
      ))}
      {view.checked && !view.note ? <p className="ag-quota-note">{view.checked}</p> : null}
    </div>
  );
}

// ---- 托管记录 ----

const BY_ICON: Record<string, string> = { managed: "shield", ui: "edit", cli: "term", device: "devices" };

function ChangeRow({ store, c, changes, showAgent, fullTime }: { store: Store; c: Change; changes: Change[]; showAgent: boolean; fullTime: boolean }) {
  const view = changeView(c);
  const state = undoState(c, changes, store.agents.list.data?.agents ?? null);
  const key = `undo:${c.id}`;
  const saving = store.agents.saveState(key).saving;
  const title = [showAgent ? view.agent : "", view.what].filter(Boolean).join(" · ");
  return (
    <li className="ag-change">
      <span className={`ag-change-icon ${c.by === "managed" ? "managed" : ""}`} title={view.by}><Icon name={BY_ICON[c.by] ?? "history"} size={12} /></span>
      <span className="ag-change-main">
        <span className="ag-change-title"><b>{title}</b><span className="ag-change-text">{view.text}</span></span>
        {c.reason ? <span className="ag-change-reason">{c.reason}</span> : null}
        <span className="ag-rec-meta">
          <span>{view.by}</span>
          {c.source ? <span>来源：{c.source}</span> : null}
          {c.undo ? <span>撤销了一条托管改动</span> : null}
        </span>
        <SaveNote store={store} path={key} />
      </span>
      <span className="ag-change-side">
        <time dateTime={c.at} title={whenText(c.at)}>{fullTime ? whenText(c.at) : clockText(c.at) || whenText(c.at)}</time>
        {state === "ok" ? <button type="button" className="btn ghost small" disabled={saving} onClick={() => store.agents.undo(c.id)}>撤销</button> : null}
        {state === "undone" ? <Tag>已撤销</Tag> : null}
        {state === "changed" ? <span className="ag-change-gone" title="那一项现在已经不是这条改成的样子，撤销不了">之后又变了</span> : null}
      </span>
    </li>
  );
}

/** 托管记录（按天分组，新的在前）；`showAgent` 为假时（执行器详情里）不写执行器名。 */
export function ChangeList({ store, changes, showAgent = true }: { store: Store; changes: Change[]; showAgent?: boolean }) {
  const all = store.agents.changes.data ?? [];
  return (
    <div className="ag-days">
      {dayGroups(changes).map((g) => (
        <div key={g.label} className="ag-day">
          <div className="ag-day-label">{g.label}</div>
          <ul className="ag-changes">
            {g.records.map((c, i) => <ChangeRow key={c.id || `${c.at}-${i}`} store={store} c={c} changes={all} showAgent={showAgent} fullTime={g.label === "时间不明"} />)}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** 托管记录页：托管自动改了什么（原因、来源、日期），能撤销；手动改的也列着（锁定从这里来）。 */
export function ChangesView({ store }: { store: Store }) {
  const { changes } = store.agents;
  const [filter, setFilter] = useState<ChangeFilter>("all");
  const records = changes.data ?? [];
  const filters = changeFilters(records);
  const active = filters.some((f) => f.key === filter) ? filter : "all";
  const shown = filterChanges(records, active);
  const latest = records.find((c) => c.by === "managed");
  return (
    <>
      <section className="ag-card ag-intro">
        <Icon name="shield" size={18} />
        <p>
          可用模型、默认模型、codex 的版本由托管维护：服务器每 15 分钟看一次在线的设备，照官方清单改，每次改动记在这里，能撤销。
          撤销或手动改过的那一项会锁定，托管不再动它；在执行器详情里点“交回托管”解锁。
          {latest ? <small>最近一次托管改动：{agoText(latest.at)}</small> : null}
        </p>
      </section>
      <Section title="记录" plain aside={changes.data ? `最近 ${records.length} 条` : undefined}>
        {changes.error && !changes.loading ? <p className="ag-save bad">托管记录没读出来：{changes.error}</p> : null}
        {records.length ? (
          <div className="ag-filters" role="radiogroup" aria-label="按谁改的筛选">
            {filters.map((f) => (
              <button type="button" key={f.key} role="radio" aria-checked={f.key === active} className={f.key === active ? "on" : undefined} onClick={() => setFilter(f.key)}>
                {f.label}<small>{f.count}</small>
              </button>
            ))}
          </div>
        ) : null}
        {shown.length ? <ChangeList store={store} changes={shown} /> : <p className="ag-none">{changes.data ? "还没有改动。" : changes.loading ? "正在读取…" : ""}</p>}
      </Section>
    </>
  );
}
