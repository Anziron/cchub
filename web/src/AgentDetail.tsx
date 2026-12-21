// 「设备」配置页：某个智能体的详情（12-15 减负，用户定：第一层只放结论，细节点进去；只标手动改过的）。
// 第一层：顶上一行（名字、设备、在线、账号，启用开关）→ 暂停横幅 → 额度一句话和额度条、近 30 天一句话 → 几行“名字 … 当前值 >”
// （权限、公司项目（12-16，只接讨论的没有）、默认模型、推理强度、版本、给 Claude 的备注；派活记录、改动记录）。点一行，第二层在右边原地打开（`store.agents.layer`），
// 顶上的路径能点回来（AgentsPane.tsx 的 `Crumbs`）。
import { useState, type ComponentType } from "react";
import {
  agentName, agentPath, companyText, deviceName, effortOptions, groupByDevice, modelOptions, NOTES_MAX, notesLength, notesProblem, onlineView, recordsOf, talkOnly, TIERS,
  type AgentInfo, type AgentModel,
} from "./agents.ts";
import { autoUpgrades, detailRows, quotaBrief, statsText, versionOf, type DetailRow } from "./agentsBrief.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { RemoveMenu } from "./AgentsAdd.tsx";
import { RecordList } from "./AgentsLog.tsx";
import { ChangeList, ManagedNote, PauseBanner, QuotaBars } from "./AgentsManaged.tsx";
import { ChoiceRow, Fact, ItemRow, LayerHead, SaveNote, Switch, Tag, useColors } from "./AgentsParts.tsx";
import { deviceColorVars } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { accountText, probeText, recentChanges } from "./managed.ts";
import type { Store } from "./store.ts";

/** 第二层的标题（顶上的路径也用）。 */
export const LAYER_TITLES: Record<string, string> = {
  tier: "权限", company: "公司项目", model: "默认模型", effort: "推理强度", version: "版本", notes: "给 Claude 的备注", log: "派活记录", changes: "改动记录",
};

// ---- 第一层 ----

/** 顶上一行：设备颜色的图标、名字和标记、设备 · 在线 · 账号，右边启用开关。 */
function Hero({ store, agent }: { store: Store; agent: AgentInfo }) {
  // 颜色按全部设备分配（和左栏同一套），只传这一台会和别处对不上。
  const colors = useColors(store, groupByDevice(store.agents.list.data?.agents ?? []).map((g) => g.device));
  const color = deviceColorVars(colors.get(agent.device) ?? 0);
  const online = onlineView(agent.online);
  const account = accountText(agent);
  const enabledPath = agentPath(agent.key, "enabled");
  const onlyTalk = agent.talk && talkOnly(agent);
  return (
    <>
      <div className="ag-hero">
        <span className="ag-hero-icon"><AgentIcon kind={agent.exec} size={26} /></span>
        <div className="ag-hero-text">
          <h2>{agentName(agent.exec)}{agent.enabled ? (agent.pause ? <Tag tone="wait">暂停中</Tag> : null) : <Tag>已停用</Tag>}{onlyTalk ? <Tag>只接讨论</Tag> : null}</h2>
          <div className="ag-hero-meta">
            <span className="ag-dev" style={color}><Icon name="devices" size={12} />{deviceName(agent.device)}</span>
            <span><i className={`dot ${online.dot}`} />{online.text === "不知道" ? "在线状态不知道" : online.text}</span>
            <span className={`tone-${account.tone}`}>{account.text}</span>
          </div>
        </div>
        <div className="ag-hero-switch">
          <span>{agent.enabled ? "启用" : "已停用"}</span>
          <Switch on={agent.enabled} label={`启用 ${agent.key}`} disabled={store.agents.saveState(enabledPath).saving} onChange={(on) => store.agents.set(enabledPath, on)} />
          <RemoveMenu store={store} agent={agent} />
        </div>
      </div>
      <div className="ag-hero-note"><SaveNote store={store} path={enabledPath} />{agent.enabled ? null : <span>已停用：「协同」和点名都不会用它。</span>}</div>
    </>
  );
}

/** 额度一句话（下面是额度条）、近 30 天一句话。 */
function Summary({ agent }: { agent: AgentInfo }) {
  const quota = quotaBrief(agent);
  return (
    <section className="ag-card ag-summary">
      <Fact label="额度">
        <span className={`ag-brief${quota.tone === "ok" ? "" : ` tone-${quota.tone}`}`}>{quota.text}</span>
        <QuotaBars agent={agent} />
      </Fact>
      <Fact label="近 30 天"><span className="ag-brief">{statsText(agent.stats)}</span></Fact>
    </section>
  );
}

function Rows({ store, rows, agent }: { store: Store; rows: DetailRow[]; agent: AgentInfo }) {
  return (
    <div className="ag-card ag-items">
      {rows.map((r) => (
        <ItemRow key={r.key} label={r.label} value={r.value} manual={r.manual} muted={r.key === "notes" && !agent.notes.trim()} onOpen={() => store.agents.openLayer(r.key)} />
      ))}
    </div>
  );
}

function FirstLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const log = store.agents.log.data;
  const changes = store.agents.changes.data;
  const rows = detailRows(agent, {
    records: log ? recordsOf(log, agent.key, Infinity).length : null,
    changes: changes ? recentChanges(changes, agent.key, Infinity).length : null,
  });
  const isRecord = (r: DetailRow) => r.key === "log" || r.key === "changes";
  return (
    <>
      <Hero store={store} agent={agent} />
      <PauseBanner store={store} agent={agent} />
      <Summary agent={agent} />
      <Rows store={store} agent={agent} rows={rows.filter((r) => !isRecord(r))} />
      <Rows store={store} agent={agent} rows={rows.filter(isRecord)} />
    </>
  );
}

// ---- 第二层 ----

/** 模型的说明：手写的中文优先，没有用官方说明；后面是支持的强度。 */
function modelHint(m: AgentModel): string {
  const text = m.notes || m.desc || (m.name && m.name !== m.id ? m.name : "");
  return [text, m.efforts.length ? `强度 ${m.efforts.join(" / ")}` : ""].filter(Boolean).join(" · ");
}

/**
 * 权限（12-16 用户定四档，默认可改）：选一档，下一次派活就按它跑；对话里只能往下调（`cc-exec run --tier`）。只有你改，
 * 托管不动；改动进改动记录（改回去就是再改一次）。设备上的 ChatGPT 改代码照旧每次先问你。
 */
function TierLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const path = agentPath(agent.key, "tier");
  const saving = store.agents.saveState(path).saving;
  return (
    <>
      <LayerHead title="权限">它干活时能做到哪一步。读哪里都行，只挡私密的东西；拿不准的会来问你。下一次派活就按新的档跑。</LayerHead>
      <SaveNote store={store} path={path} />
      <div className="ag-card ag-choices" role="radiogroup" aria-label="权限">
        {TIERS.map((t) => (
          <ChoiceRow key={t.value} checked={t.value === agent.tier} disabled={saving} label={t.value === "write" ? `${t.name}（默认）` : t.name} hint={t.hint} onPick={() => store.agents.set(path, t.value)} />
        ))}
      </div>
      {agent.device === "server" ? null : (
        <p className="ag-layer-foot ag-none">它在 {deviceName(agent.device)} 上跑：改代码照旧每次先问你，搬到服务器上以后才按这里的档逐条把关。</p>
      )}
    </>
  );
}

/** 公司项目（git 远端不是你自己的 GitHub）：放行了「协同」自动派活才会挑它，你点名的照常派。 */
function CompanyLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const path = agentPath(agent.key, "company");
  const saving = store.agents.saveState(path).saving;
  return (
    <>
      <LayerHead title="公司项目">git 远端不是你自己 GitHub 的项目算公司项目。放行了，「协同」开着自动时 Claude 才会把公司项目的活派给它；你点名的照常派。</LayerHead>
      <SaveNote store={store} path={path} />
      <div className="ag-card ag-choices" role="radiogroup" aria-label="公司项目">
        {[true, false].map((on) => (
          <ChoiceRow key={String(on)} checked={agent.company === on} disabled={saving} label={companyText(on)} hint={on ? "自动派活时会挑它做公司项目" : "公司项目只在你点名时派给它"} onPick={() => store.agents.set(path, on)} />
        ))}
      </div>
    </>
  );
}

/** 默认模型：可用模型清单（说明、强度、中转有没有），选一个；托管着的写托管怎么选，手动的能交回托管。 */
function ModelLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const path = agentPath(agent.key, "model");
  const saving = store.agents.saveState(path).saving;
  const deviceModel = agent.observed?.device_model ?? "";
  return (
    <>
      <LayerHead title="默认模型">Claude 派活时没写模型就用它。</LayerHead>
      <ManagedNote store={store} agent={agent} field="model" />
      <SaveNote store={store} path={path} />
      <div className="ag-card ag-choices" role="radiogroup" aria-label="默认模型">
        {modelOptions(agent).map((o) => {
          const m = agent.models.find((x) => x.id === o.value);
          const hint = !o.value ? (deviceModel ? `设备上现在是 ${deviceModel}` : "用设备上配置的模型") : m ? modelHint(m) : "不在可用模型清单里";
          const tags = m?.relay === true ? <Tag tone="ok">中转有</Tag> : m?.relay === false ? <Tag>中转没有</Tag> : null;
          return <ChoiceRow key={o.value} checked={o.value === agent.model} disabled={saving} label={o.label} mono={!!o.value} hint={hint || undefined} tags={tags} onPick={() => store.agents.set(path, o.value)} />;
        })}
      </div>
      <div className="ag-layer-foot"><ManagedNote store={store} agent={agent} field="models" /></div>
    </>
  );
}

/** 推理强度：档位一个个列出来，选一个。 */
function EffortLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const path = agentPath(agent.key, "effort");
  const saving = store.agents.saveState(path).saving;
  const options = effortOptions(agent);
  return (
    <>
      <LayerHead title="推理强度">Claude 派活时没写强度就用它。</LayerHead>
      <SaveNote store={store} path={path} />
      {options.length > 1 ? (
        <div className="ag-card ag-choices" role="radiogroup" aria-label="推理强度">
          {options.map((o) => (
            <ChoiceRow key={o.value} checked={o.value === agent.effort} disabled={saving} label={o.value ? o.label : "默认"} hint={o.value ? undefined : "用设备上配置的强度"} onPick={() => store.agents.set(path, o.value)} />
          ))}
        </div>
      ) : <p className="ag-none">这个智能体不能调强度。</p>}
    </>
  );
}

/** 版本：现在的版本、自动升级（托管着 / 固定，能交回托管）、上次检查；公开仓库用的临时目录也放这里。 */
function VersionLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const version = versionOf(agent);
  const probe = agent.observed ? probeText(agent.observed) : null;
  const managed = autoUpgrades(agent) || agent.locked.includes("version");
  return (
    <>
      <LayerHead title="版本" />
      <ManagedNote store={store} agent={agent} field="version" />
      <section className="ag-card">
        <Fact label="现在的版本">{version ? <code className="ag-mono">{version}</code> : <span className="tone-muted">看不到</span>}</Fact>
        <Fact label="装在哪">{deviceName(agent.device)}{agent.observed?.install === "npm" ? "，npm 全局安装" : ""}</Fact>
        {probe ? <Fact label="上次检查"><span className={`tone-${probe.tone}`}>{probe.text}</span></Fact> : null}
        {agent.scratch ? <Fact label="临时目录"><code className="ag-mono">{agent.scratch}</code><small>公开仓库的活克隆到这里</small></Fact> : null}
      </section>
      {managed ? null : <p className="ag-layer-foot ag-none">托管只给 npm 装的 codex 自动升级，这一种在设备上自己升级。</p>}
    </>
  );
}

/** 给 Claude 的备注：看着像一段文字，改了才出“取消 / 保存”；超长在本地拦下。 */
function Notes({ store, agent }: { store: Store; agent: AgentInfo }) {
  const [text, setText] = useState(agent.notes);
  const path = agentPath(agent.key, "notes");
  const state = store.agents.saveState(path);
  const problem = notesProblem(text);
  const dirty = text !== agent.notes;
  return (
    <div className={`ag-notes${dirty ? " dirty" : ""}`}>
      <textarea
        aria-label="给 Claude 的备注"
        rows={5}
        placeholder="例：只读调查和跨文件改动都可以，大任务先拆开再派"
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

function NotesLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  return (
    <>
      <LayerHead title="给 Claude 的备注">这个智能体适合干什么、有什么脾气。Claude 挑谁来做、怎么派时会参考。</LayerHead>
      <section className="ag-card"><Notes key={`${agent.key}\n${agent.notes}`} store={store} agent={agent} /></section>
    </>
  );
}

function LogLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const log = store.agents.log.data;
  const records = recordsOf(log ?? [], agent.key, Infinity);
  return (
    <>
      <LayerHead title="派活记录">派给它的活和讨论，新的在前。</LayerHead>
      {records.length ? <RecordList store={store} records={records} showAgent={false} /> : <p className="ag-none">{log ? "近来没有派过活。" : "正在读取…"}</p>}
    </>
  );
}

function ChangesLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const all = store.agents.changes.data;
  const changes = recentChanges(all ?? [], agent.key, Infinity);
  return (
    <>
      <LayerHead title="改动记录">托管和你对它改过什么，新的在前；托管的改动能撤销。</LayerHead>
      {changes.length ? <ChangeList store={store} changes={changes} showAgent={false} /> : <p className="ag-none">{all ? "还没有改过它。" : "正在读取…"}</p>}
    </>
  );
}

const LAYERS: Record<string, ComponentType<{ store: Store; agent: AgentInfo }>> = {
  tier: TierLayer, company: CompanyLayer, model: ModelLayer, effort: EffortLayer, version: VersionLayer, notes: NotesLayer, log: LogLayer, changes: ChangesLayer,
};

export function AgentView({ store, agent }: { store: Store; agent: AgentInfo }) {
  const layer = store.agents.layer;
  const Layer = layer ? LAYERS[layer] : undefined;
  return Layer ? <Layer store={store} agent={agent} /> : <FirstLayer store={store} agent={agent} />;
}
