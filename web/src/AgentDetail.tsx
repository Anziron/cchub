// 「设备」配置页：某个执行器的详情。页头（名字、设备、在线、登录、版本、启用开关）→ 暂停横幅 → 账号和额度 → 近 30 天的数字卡片
// → 默认设置（模型菜单、强度档位、版本；托管的标“托管”，手动改过的能交回托管）→ 说明（改了才出保存）→ 可用模型（托管同步）
// → 托管记录（能撤销）→ 最近的派活。
import { useState } from "react";
import {
  agentPath, defaultChoice, deviceName, effortOptions, groupByDevice, modelOptions, NOTES_MAX, notesLength, notesProblem, onlineView, recordsOf, statTiles,
  type AgentInfo, type AgentModel,
} from "./agents.ts";
import { RecordList } from "./AgentsLog.tsx";
import { AccountSection, ChangeList, ManagedTag, PauseBanner } from "./AgentsManaged.tsx";
import { SaveNote, Section, Seg, Setting, Switch, Tag, Tiles, useColors } from "./AgentsParts.tsx";
import { Dropdown } from "./Common.tsx";
import { deviceColorVars } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { recentChanges } from "./managed.ts";
import type { Store } from "./store.ts";

/** 默认模型：弹出菜单，每个模型带说明（和 Claude 模型菜单同一种写法）。 */
function ModelPick({ store, agent }: { store: Store; agent: AgentInfo }) {
  const path = agentPath(agent.key, "model");
  const saving = store.agents.saveState(path).saving;
  const options = modelOptions(agent);
  const current = options.find((o) => o.value === agent.model);
  return (
    <Dropdown label="默认模型" className="ag-pick" menuClass="ag-pick-menu" button={<><span>{current?.label ?? defaultChoice(agent.model)}</span><Icon name="down" size={12} /></>}>
      {(close) => options.map((o) => (
        <button type="button" key={o.value} role="menuitemradio" aria-checked={o.value === agent.model} disabled={saving}
          onClick={() => { close(); if (o.value !== agent.model) store.agents.set(path, o.value); }}>
          <span><b>{o.label}</b>{o.hint ? <small>{o.hint}</small> : null}</span>
          {o.value === agent.model ? <Icon name="check" size={14} /> : <i className="check-space" />}
        </button>
      ))}
    </Dropdown>
  );
}

/** 说明：看着像一段文字，改了才出“取消 / 保存”；超长在本地拦下。 */
function Notes({ store, agent }: { store: Store; agent: AgentInfo }) {
  const [text, setText] = useState(agent.notes);
  const path = agentPath(agent.key, "notes");
  const state = store.agents.saveState(path);
  const problem = notesProblem(text);
  const dirty = text !== agent.notes;
  return (
    <div className={`ag-notes${dirty ? " dirty" : ""}`}>
      <textarea
        aria-label="说明"
        rows={3}
        placeholder="这个执行器适合干什么、有什么脾气（自动指派时会参考）"
        value={text}
        onChange={(e) => { setText(e.target.value); store.agents.dismissSave(path); }}
      />
      <div className="ag-notes-foot">
        <span className={`ag-count${problem ? " bad" : ""}`}>{notesLength(text)} / {NOTES_MAX}</span>
        {problem ? <span className="ag-save bad">{problem}</span> : <SaveNote store={store} path={path} />}
        {dirty ? (
          <span className="ag-notes-actions">
            <button type="button" className="btn quiet" disabled={state.saving} onClick={() => { setText(agent.notes); store.agents.dismissSave(path); }}>取消</button>
            <button type="button" className="btn solid" disabled={!!problem || state.saving} onClick={() => store.agents.set(path, text)}>保存</button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

const LOGIN_TONE: Record<string, string> = { 已登录: "ok", "已登录（API key）": "ok", 未登录: "bad", 未安装: "bad" };

/** 可用模型多的（反重力 20 个）先列这么多。 */
const MODELS_SHOWN = 8;

/** 可用模型：型号、说明（手写的中文优先，没有用官方说明）、支持的强度、中转有没有、是不是默认。 */
function ModelList({ agent }: { agent: AgentInfo }) {
  const [all, setAll] = useState(false);
  const shown = all ? agent.models : agent.models.slice(0, MODELS_SHOWN);
  const text = (m: AgentModel) => m.notes || m.desc || (m.name && m.name !== m.id ? m.name : "") || "没有说明";
  return (
    <>
      <ul className="ag-models">
        {shown.map((m) => (
          <li key={m.id}>
            <code>{m.id}</code>
            <span className="ag-model-text">{text(m)}{m.efforts.length ? <small>强度：{m.efforts.join(" / ")}</small> : null}</span>
            {m.relay === true ? <Tag tone="ok">中转有</Tag> : m.relay === false ? <Tag>中转没有</Tag> : null}
            {m.id === agent.model ? <Tag tone="busy">默认</Tag> : null}
          </li>
        ))}
      </ul>
      {agent.models.length > MODELS_SHOWN ? (
        <button type="button" className="link-btn ag-more" onClick={() => setAll(!all)}>{all ? "收起" : `展开全部 ${agent.models.length} 个`}</button>
      ) : null}
    </>
  );
}

export function AgentView({ store, agent }: { store: Store; agent: AgentInfo }) {
  // 颜色按全部设备分配（和左栏、总览同一套），只传这一台会和别处对不上。
  const colors = useColors(store, groupByDevice(store.agents.list.data?.agents ?? []).map((g) => g.device));
  const color = deviceColorVars(colors.get(agent.device) ?? 0);
  const online = onlineView(agent.online);
  const recent = recordsOf(store.agents.log.data ?? [], agent.key);
  const enabledPath = agentPath(agent.key, "enabled");
  const effortPath = agentPath(agent.key, "effort");
  const efforts = effortOptions(agent).map((o) => (o.value ? o : { ...o, label: "默认" }));
  const version = agent.version || agent.observed?.version || "";
  const changes = recentChanges(store.agents.changes.data ?? [], agent.key);
  return (
    <>
      <div className="ag-hero">
        <span className="ag-hero-icon" style={color}><Icon name="term" size={18} /></span>
        <div className="ag-hero-text">
          <h2>{agent.exec}{agent.enabled ? (agent.pause ? <Tag tone="wait">暂停中</Tag> : null) : <Tag>已停用</Tag>}{agent.talk && agent.exec !== "codex" && agent.exec !== "cursor" ? <Tag>只接讨论</Tag> : null}</h2>
          <div className="ag-hero-meta">
            <span className="ag-dev" style={color}><Icon name="devices" size={12} />{deviceName(agent.device)}</span>
            <span><i className={`dot ${online.dot}`} />{online.text === "不知道" ? "在线状态不知道" : online.text}</span>
            <span className={`tone-${LOGIN_TONE[agent.login] ?? "muted"}`}>{agent.login}</span>
            {version ? <span className="ag-version">v{version}</span> : null}
          </div>
        </div>
        <div className="ag-hero-switch">
          <span>{agent.enabled ? "启用" : "已停用"}</span>
          <Switch on={agent.enabled} label={`启用 ${agent.key}`} disabled={store.agents.saveState(enabledPath).saving} onChange={(on) => store.agents.set(enabledPath, on)} />
        </div>
      </div>
      <div className="ag-hero-note"><SaveNote store={store} path={enabledPath} />{agent.enabled ? null : <span>已停用：自动指派和点名都不会用它。</span>}</div>
      <PauseBanner store={store} agent={agent} />

      <AccountSection store={store} agent={agent} />

      <Section title="近 30 天" plain>
        <Tiles tiles={statTiles(agent.stats)} />
      </Section>

      <Section title="默认设置" aside="没指定模型、强度时用它">
        <Setting label="默认模型" note="Claude 派活时没写模型就用它；在这里改了就不再托管">
          <ModelPick store={store} agent={agent} />
          <ManagedTag store={store} agent={agent} field="model" />
          <SaveNote store={store} path={agentPath(agent.key, "model")} />
        </Setting>
        <Setting label="默认强度" note="推理强度">
          {agent.efforts.length || agent.effort ? (
            <Seg value={agent.effort} options={efforts} label="默认强度" disabled={store.agents.saveState(effortPath).saving} onChange={(v) => store.agents.set(effortPath, v)} />
          ) : <span className="ag-value muted">这个执行器不能调强度</span>}
          <SaveNote store={store} path={effortPath} />
        </Setting>
        {version ? (
          <Setting label="版本" note={agent.observed?.install === "npm" ? "npm 装的，托管自动升级" : "设备上装的版本"}>
            <code className="ag-value mono">{version}</code>
            <ManagedTag store={store} agent={agent} field="version" />
          </Setting>
        ) : null}
        {agent.scratch ? (
          <Setting label="临时目录" note="公开仓库的活克隆到这里；只能看">
            <code className="ag-value mono">{agent.scratch}</code>
          </Setting>
        ) : null}
      </Section>

      <Section title="说明" aside="手写的，自动指派时参考">
        <Notes key={`${agent.key}\n${agent.notes}`} store={store} agent={agent} />
      </Section>

      <Section title="可用模型" aside={<ManagedTag store={store} agent={agent} field="models" />}>
        {agent.models.length ? <ModelList agent={agent} /> : <p className="ag-none pad">没有检测到模型列表。</p>}
      </Section>

      <Section title="托管记录" plain aside={changes.length ? <button type="button" className="link-btn" onClick={() => store.agents.select("changes")}>全部记录</button> : undefined}>
        {changes.length ? <ChangeList store={store} changes={changes} showAgent={false} /> : <p className="ag-none">{store.agents.changes.data ? "托管还没改过它。" : "正在读取…"}</p>}
      </Section>

      <Section title="最近的派活" plain aside={recent.length ? <button type="button" className="link-btn" onClick={() => store.agents.select("log")}>全部记录</button> : undefined}>
        {recent.length ? <RecordList store={store} records={recent} showAgent={false} /> : <p className="ag-none">{store.agents.log.data ? "近来没有派过活。" : "正在读取…"}</p>}
      </Section>
    </>
  );
}
