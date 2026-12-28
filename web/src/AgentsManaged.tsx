// 「设备」页里托管相关的部分（托管轮 3，12-15 减负）：托管记录页和列表（一行一句，撤销收进行尾菜单、先确认）、额度条、暂停横幅、
// 第二层里“托管着 / 你改过”的一句话（交回托管）。
// 显示规则在 managed.ts；改登记表都经 store.agents（undo / unlock，服务器校验），保存状态就近显示（SaveNote）。
import { useEffect, useState } from "react";
import { agoText, clockText, dayGroups, isTime, whenText, type AgentInfo, type Change } from "./agents.ts";
import { AgentFilter, FilterMenu, SaveNote, Section } from "./AgentsParts.tsx";
import { Dropdown, MenuItem } from "./Common.tsx";
import { Modal } from "./Dialogs.tsx";
import { Icon } from "./Icon.tsx";
import {
  byText, changeAgent, changedBy, changeFilters, changeSentence, filterChanges, managedMark, pauseChange, pauseView, QUOTA_LIMIT, quotaView, undoPreview, undoState,
  type ChangeFilter, type ManagedField,
} from "./managed.ts";
import type { Store } from "./store.ts";

// ---- 托管 / 手动（第二层） ----

/**
 * “模型和额度”里一句话说清可用模型、版本归谁管：托管着的写托管怎么管它；手动改过的（锁定）写“你改过”并给“交回托管”。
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
        {view.back || isTime(agent.pause.at) ? <small>{[isTime(agent.pause.at) ? `${whenText(agent.pause.at)} 停的` : "", view.back].filter(Boolean).join("，")}</small> : null}
        {key ? <SaveNote store={store} path={key} /> : null}
      </div>
      {change ? <button type="button" className="btn ghost small" disabled={store.agents.saveState(key).saving} onClick={() => store.agents.undo(change)}>马上恢复</button> : null}
    </div>
  );
}

// ---- 额度条 ----

/** 额度条（“模型和额度”里，在额度一句话下面）：每个窗口一条，竖线是自动派的上限 80%；恢复时间在悬停说明里。 */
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

const BY_ICON: Record<string, string> = { managed: "shield", ui: "edit", cli: "term", device: "devices", setup: "plus", claude: "compose" };

/** 托管记录的一行：谁做的（图标）、一句话、时间；能撤销的行尾一个“更多”菜单（撤销收在里面，先确认）。点开看为什么、谁、来源。 */
function ChangeRow({ store, c, changes, showAgent, fullTime, open, onToggle, onUndo }: {
  store: Store; c: Change; changes: Change[]; showAgent: boolean; fullTime: boolean; open: boolean; onToggle: () => void; onUndo: (c: Change) => void;
}) {
  const state = undoState(c, changes, store.agents.list.data?.agents ?? null);
  return (
    <li className={`ag-rec ag-change${open ? " open" : ""}`}>
      <div className="ag-change-line">
        <button type="button" className="ag-rec-head" aria-expanded={open} onClick={onToggle}>
          <span className={`ag-change-icon ${c.by === "managed" ? "managed" : ""}`} title={byText(c)}><Icon name={BY_ICON[changedBy(c)] ?? "history"} size={12} /></span>
          <span className="ag-rec-line">{changeSentence(c, showAgent)}</span>
          {state === "undone" ? <span className="ag-rec-state">已撤销</span> : null}
          <time className="ag-rec-time" dateTime={c.at} title={whenText(c.at)}>{fullTime ? whenText(c.at) : clockText(c.at) || whenText(c.at)}</time>
        </button>
        {state === "ok" ? (
          <Dropdown label="更多" fixed className="ag-row-more" button={<Icon name="more" size={15} />}>
            {(close) => <MenuItem icon="reset" label="撤销这次改动…" onClick={() => { close(); onUndo(c); }} />}
          </Dropdown>
        ) : <span className="ag-row-more-space" aria-hidden="true" />}
      </div>
      {open ? <ChangeBody c={c} state={state} /> : null}
    </li>
  );
}

/** 点开一条：为什么（托管写的原因，或对话里你的原话）、谁在什么时候改的，撤不了的说原因；来源灰字最后。 */
function ChangeBody({ c, state }: { c: Change; state: ReturnType<typeof undoState> }) {
  const facts = [byText(c), whenText(c.at), c.undo ? "这条是撤销" : ""].filter(Boolean);
  return (
    <div className="ag-rec-body">
      {c.reason ? <p className="ag-change-reason">{c.reason}</p> : null}
      {c.why ? <p className="ag-change-reason">你说的：{c.why}</p> : null}
      <p className="ag-rec-facts">{facts.join(" · ")}</p>
      {state === "undone" ? <p className="ag-rec-facts">已经撤销过了。</p> : null}
      {state === "changed" ? <p className="ag-rec-facts">那一项后来又变了，这条撤不了。</p> : null}
      {c.source || c.id ? <p className="ag-rec-meta">{[c.source ? `来源 ${c.source}` : "", c.id ? `编号 ${c.id}` : ""].filter(Boolean).join(" · ")}</p> : null}
    </div>
  );
}

/** 撤销确认框（用户 12-15 定）：撤的是哪一项、“当前 → 撤销后回到”、撤了以后会怎样；服务器拒了就在框里说原因，撤成了自己关上。 */
function UndoDialog({ store, change, onClose }: { store: Store; change: Change; onClose: () => void }) {
  const key = `undo:${change.id}`;
  const state = store.agents.saveState(key);
  const [sent, setSent] = useState(false);
  const preview = undoPreview(change);
  const close = () => { store.agents.dismissSave(key); onClose(); };
  useEffect(() => {
    if (sent && !state.saving && !state.error) onClose();
  }, [sent, state.saving, state.error, onClose]);
  return (
    <Modal title="撤销这次改动？" onClose={close} className="ag-undo">
      <p className="help first">{preview.what}</p>
      <div className="ag-undo-cmp">
        <div><small>当前</small><b>{preview.now}</b></div>
        <Icon name="chev" size={14} />
        <div><small>撤销后回到</small><b>{preview.back}</b></div>
      </div>
      <p className="help">{preview.note}</p>
      {state.error ? <p className="help bad" role="alert">没撤成：{state.error}</p> : null}
      <div className="actions end">
        <button type="button" className="btn quiet" onClick={close}>取消</button>
        <button type="button" className="btn solid" disabled={state.saving} onClick={() => { store.agents.dismissSave(key); setSent(true); store.agents.undo(change.id); }}>
          {state.saving ? "正在撤销…" : "撤销"}
        </button>
      </div>
    </Modal>
  );
}

/** 托管记录（按天分组，新的在前；一次展开一条）；`showAgent` 为假时（只看一个智能体的）不写是谁的。 */
function ChangeList({ store, changes, showAgent }: { store: Store; changes: Change[]; showAgent: boolean }) {
  const all = store.agents.changes.data ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<Change | null>(null);
  // 早期的改动没有编号：用时间、项、谁改的当键，刷新后前面多了几条，展开的那条也不会错位。
  const keyOf = (c: Change) => c.id || `${c.at}|${c.path}|${c.by}`;
  return (
    <div className="ag-days">
      {dayGroups(changes).map((g) => (
        <div key={g.label} className="ag-day">
          <div className="ag-day-label">{g.label}</div>
          <ul className="ag-recs">
            {g.records.map((c) => (
              <ChangeRow key={keyOf(c)} store={store} c={c} changes={all} showAgent={showAgent} fullTime={g.label === "时间不明"}
                open={open === keyOf(c)} onToggle={() => setOpen(open === keyOf(c) ? null : keyOf(c))} onUndo={setUndoing} />
            ))}
          </ul>
        </div>
      ))}
      {undoing ? <UndoDialog store={store} change={undoing} onClose={() => setUndoing(null)} /> : null}
    </div>
  );
}

/** 托管记录页：托管、你、Claude 照你说的改了什么，一行一句；说明收在 ⓘ 里，右上角按智能体、按谁改的筛选。 */
export function ChangesView({ store }: { store: Store }) {
  const { changes, only } = store.agents;
  const [filter, setFilter] = useState<ChangeFilter>("all");
  const all = changes.data ?? [];
  const records = only ? all.filter((c) => changeAgent(c) === only) : all;
  const filters = changeFilters(records);
  const active = filters.some((f) => f.key === filter) ? filter : "all";
  const shown = filterChanges(records, active);
  const latest = records.find((c) => c.by === "managed");
  const info = (
    <>
      {"可用模型、默认模型、ChatGPT 的版本由托管维护：服务器每 15 分钟看一次在线的设备，照官方清单改，每次改动记在这里，托管的能撤销。"
        + "撤销或你手动改过的那一项会锁定，托管不再动它；在它的“模型和额度”里交回。"}
      {latest ? <small>最近一次托管改动：{agoText(latest.at)}</small> : null}
    </>
  );
  return (
    <Section title={changes.data ? `最近 ${records.length} 条` : "托管记录"} plain info={info} aside={all.length ? (
      <>
        <AgentFilter store={store} page="changes" keys={all.map(changeAgent)} />
        <FilterMenu label="按谁改的筛选" value={active} options={filters} onChange={setFilter} />
      </>
    ) : undefined}>
      {changes.error && !changes.loading ? <p className="ag-save bad">托管记录没读出来：{changes.error}</p> : null}
      {shown.length ? <ChangeList store={store} changes={shown} showAgent={!only} /> : <p className="ag-none">{changes.data ? "还没有改动。" : changes.loading ? "正在读取…" : ""}</p>}
    </Section>
  );
}
