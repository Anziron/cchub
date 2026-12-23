// 智能体页的第二层“模型和额度”（从头像下面那一行点进来）：额度、模型、思考深度、版本。别的设置 12-22 起都在右边的对话里说
// （AgentPage.tsx）。
import type { ReactNode } from "react";
import { agentPath, deviceName, pinned, type AgentInfo, type AgentModel } from "./agents.ts";
import { autoUpgrades, quotaBrief, versionOf } from "./agentsBrief.ts";
import { ManagedNote, QuotaBars } from "./AgentsManaged.tsx";
import { ChoiceRow, Fact, LayerHead, SaveNote, Section, Tag } from "./AgentsParts.tsx";
import { probeText } from "./managed.ts";
import type { Store } from "./store.ts";

interface Option {
  value: string;
  hint?: string;
  tags?: ReactNode;
}

/** 模型的说明：手写的中文优先，没有用官方说明；后面是能调的思考深度。 */
function modelOption(m: AgentModel): Option {
  const text = m.notes || m.desc || (m.name && m.name !== m.id ? m.name : "");
  return {
    value: m.id,
    hint: [text, m.efforts.length ? `思考深度 ${m.efforts.join(" / ")}` : ""].filter(Boolean).join(" · "),
    tags: m.relay === true ? <Tag tone="ok">中转有</Tag> : m.relay === false ? <Tag>中转没有</Tag> : null,
  };
}

/** 模型、思考深度：第一项是 Claude 自己选（没固定）；选了别的就一直用它，直到再交给 Claude。 */
function Choices({ store, agent, field, title, auto, options }: { store: Store; agent: AgentInfo; field: "model" | "effort"; title: string; auto: string; options: Option[] }) {
  const a = store.agents;
  const path = agentPath(agent.key, field);
  const unlock = `unlock:${agent.key}.${field}`;
  const saving = a.saveState(path).saving || a.saveState(unlock).saving;
  const now = pinned(agent, field);
  // 固定着的后来从清单里没了，也要看得到。
  const all = now && !options.some((o) => o.value === now) ? [...options, { value: now, hint: "不在清单里" }] : options;
  return (
    <Section title={title} plain aside={<><SaveNote store={store} path={path} /><SaveNote store={store} path={unlock} /></>}>
      <div className="ag-card ag-choices" role="radiogroup" aria-label={title}>
        <ChoiceRow checked={!now} disabled={saving} label="Claude 自己选" hint={auto} onPick={() => a.unlock(agent.key, field)} />
        {all.map((o) => <ChoiceRow key={o.value} mono checked={o.value === now} disabled={saving} label={o.value} hint={o.hint} tags={o.tags} onPick={() => a.set(path, o.value)} />)}
      </div>
    </Section>
  );
}

export function ModelLayer({ store, agent }: { store: Store; agent: AgentInfo }) {
  const quota = quotaBrief(agent);
  const version = versionOf(agent);
  const probe = agent.observed ? probeText(agent.observed) : null;
  const onDevice = agent.observed?.device_model ?? "";
  return (
    <>
      <LayerHead title="模型和额度" />
      <section className="ag-card ag-section">
        <Fact label="额度">
          <span className={`ag-brief${quota.tone === "ok" ? "" : ` tone-${quota.tone}`}`}>{quota.text}</span>
          <QuotaBars agent={agent} />
        </Fact>
      </section>
      <Choices store={store} agent={agent} field="model" title="模型" options={agent.models.map(modelOption)}
        auto={`派活时按任务挑；Bot 派的活用 ${agent.model || (onDevice ? `设备上配的 ${onDevice}` : "设备上配的")}`} />
      <div className="ag-section"><ManagedNote store={store} agent={agent} field="models" /></div>
      {agent.efforts.length ? (
        <Choices store={store} agent={agent} field="effort" title="思考深度" options={agent.efforts.map((value) => ({ value }))}
          auto={`派活时按任务挑；Bot 派的活用 ${agent.effort || "设备上配的"}`} />
      ) : null}
      <Section title="版本" plain>
        <ManagedNote store={store} agent={agent} field="version" />
        <div className="ag-card">
          <Fact label="现在的版本">{version ? <code className="ag-mono">{version}</code> : <span className="tone-muted">看不到</span>}</Fact>
          <Fact label="装在哪">{deviceName(agent.device)}{agent.observed?.install === "npm" ? "，npm 全局安装" : ""}</Fact>
          {probe ? <Fact label="上次检查"><span className={`tone-${probe.tone}`}>{probe.text}</span></Fact> : null}
          {agent.scratch ? <Fact label="临时目录"><code className="ag-mono">{agent.scratch}</code><small>公开仓库的活克隆到这里</small></Fact> : null}
        </div>
        {autoUpgrades(agent) || agent.locked.includes("version") ? null : <p className="ag-none">托管只给 npm 装的 codex 自动升级，这一种自己升级。</p>}
      </Section>
    </>
  );
}
