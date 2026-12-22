import { useEffect, useState, type ReactNode } from "react";
import { agentName, COLLAB_AUTO, OLD_HUBD, type Collab } from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { Switch } from "./AgentsParts.tsx";
import { agentRows, collabButton, collabLabel, kindOf, modelChoices, nobodyUsable } from "./collab.ts";
import { Dropdown } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import { describeCwd } from "./paths.ts";
import type { Store } from "./store.ts";

interface Props {
  store: Store;
  /** 会话 ID；新会话页是 `NEW_DRAFT`（空串），还没开始的侧边对话是 `side:<主对话>`（见 `store.collab`）。 */
  draftKey: string;
  /** 项目目录：手动时知道哪几台做得了这个项目。 */
  cwd?: string;
}

/**
 * 输入框左下角的「协同」（规矩见 `collab.ts` 开头；用户 12-15 晚定的三层，12-22 去掉说明）：按钮写这个对话现在是什么
 * （自动 / 那家和模型 / 已关，不写设备）；点开第一行是开关，紧接着“自动 | 手动”，手动时每一台一行、写明在哪台设备，
 * 选了一台后“模型 ›”进第二层。谁参与了写在对话里。
 */
export function CollabMenu({ store, draftKey, cwd }: Props) {
  const connected = store.connection === "connected";
  // 打开对话、连上服务器时读这个对话的「协同」，登记表也读一次（按钮上的模型名、草稿跟的默认）。
  useEffect(() => {
    if (!connected) return;
    store.refreshCollab(draftKey);
    store.agents.ensureList();
  }, [store, draftKey, connected]);
  const collab = store.collab(draftKey);
  const button = collabButton(collab, store.agents.list.data?.agents);
  return (
    <Dropdown label={collabLabel(collab)} fixed up align="left" className={`collab-trigger mode-${collab.mode}`} menuClass="collab-panel"
      button={<>
        {button.logo ? <AgentIcon kind={button.logo} size={14} /> : <Icon name={button.icon ?? "agents"} size={14} />}
        <span className="collab-trigger-text">{button.text}</span>
      </>}>
      {(close) => <CollabPanel store={store} draftKey={draftKey} device={describeCwd(cwd).device} close={close} />}
    </Dropdown>
  );
}

/** 选单里的提示（读取中、出错、旧 hubd）。 */
function Note({ bad, action, children }: { bad?: boolean; action?: ReactNode; children: ReactNode }) {
  return <p className={`collab-note${bad ? " bad" : ""}`}><span>{children}</span>{action}</p>;
}

function CollabPanel({ store, draftKey, device, close }: { store: Store; draftKey: string; device: string; close: () => void }) {
  const agents = store.agents;
  // 点了“手动”还没选哪家：只在这次打开的选单里记着，选了一家才存。
  const [picking, setPicking] = useState(false);
  const [models, setModels] = useState(false);
  // 每次打开都重读：谁能用、这个对话的「协同」都可能在别处改过。
  useEffect(() => {
    agents.refreshList();
    store.refreshCollab(draftKey);
  }, [agents, store, draftKey]);
  if (agents.unsupported) return <Note bad>{OLD_HUBD}</Note>;
  const collab = store.collab(draftKey);
  const state = agents.sessionState(draftKey);
  const list = agents.list;
  const set = (value: Collab) => store.setCollab(draftKey, value);
  const draft = !draftKey || draftKey.startsWith("side:");
  const on = collab.mode !== "none";
  const manual = collab.mode === "only" || picking;
  const choices = modelChoices(list.data?.agents ?? [], collab, device);
  const reload = (action: () => void) => <button type="button" className="link-btn" onClick={action}>重新读取</button>;
  const foot = (
    <>
      {state.error ? <Note bad action={draft ? undefined : reload(() => store.refreshCollab(draftKey))}>{state.error}</Note> : null}
      <div className="menu-sep" />
      <button type="button" className="mi collab-manage" onClick={() => { close(); store.openAgents(); }}>
        <Icon name="devices" size={14} className="mi-icon" />
        <span className="mi-label">去「设备」页</span>
        <Icon name="chev" size={12} className="collab-chev" />
      </button>
    </>
  );

  if (models && collab.mode === "only") {
    const pick = (model: string) => { set({ mode: "only", agent: collab.agent, model, effort: "" }); setModels(false); };
    return (
      <>
        <button type="button" className="menu-back" onClick={() => setModels(false)}><Icon name="back" size={13} />{agentName(kindOf(collab.agent))} 的模型</button>
        <div className="collab-models">
          <Choice checked={!collab.model} label="Claude 自己选" onPick={() => pick("")} />
          {choices.map((m) => <Choice key={m.id} checked={m.checked} label={m.name} desc={m.desc} onPick={() => pick(m.id)} />)}
        </div>
      </>
    );
  }

  const model = collab.mode === "only" && collab.model ? choices.find((m) => m.checked)?.name ?? collab.model : "Claude 自己选";
  const rows = list.data ? agentRows(list.data.agents, collab, device) : [];
  return (
    <>
      <div className="collab-head">
        <b>协同</b>
        <Switch on={on} label="协同" disabled={state.saving} onChange={(next) => { setPicking(false); set(next ? COLLAB_AUTO : { mode: "none" }); }} />
      </div>
      {on ? (
        <>
          <div className="collab-seg" role="radiogroup" aria-label="怎么找">
            <button type="button" role="radio" aria-checked={!manual} className={manual ? undefined : "on"}
              onClick={() => { setPicking(false); if (collab.mode !== "auto") set(COLLAB_AUTO); }}>自动</button>
            <button type="button" role="radio" aria-checked={manual} className={manual ? "on" : undefined} onClick={() => setPicking(true)}>手动</button>
          </div>
          {manual ? (
            <>
              {list.error && !list.data ? <Note bad action={reload(() => agents.refreshList())}>{list.error}</Note> : null}
              {!list.data && !list.error ? <Note>正在读取…</Note> : null}
              {rows.map((r) => (
                <Choice key={r.key} checked={r.checked} icon={<AgentIcon kind={r.kind} size={15} />} label={agentName(r.kind)} disabled={r.disabled} hint={r.where}
                  onPick={() => { setPicking(false); set({ mode: "only", agent: r.key, model: "", effort: "" }); }} />
              ))}
              {list.data && !rows.length ? <Note>登记表里还没有智能体</Note> : null}
              {collab.mode === "only" && choices.length > 1 ? (
                <button type="button" className="mi collab-model" onClick={() => setModels(true)}>
                  <span className="mi-label">模型</span>
                  <small className="mi-hint">{model}</small>
                  <Icon name="chev" size={12} className="collab-chev" />
                </button>
              ) : null}
            </>
          ) : nobodyUsable(list.data) ? <Note>现在没有能用的智能体，Claude 自己做</Note> : null}
        </>
      ) : null}
      {foot}
    </>
  );
}

/**
 * 单选的一行：圆圈、可选的图标（各家的产品标志）、名字；`hint` 是右边小字（在哪台设备、用不了的原因），`desc` 是名字下面一行
 * （模型的官方说明）。用不了的变灰、点不了（已经选中的除外，好让人看到）；点已经选中的不再保存一次。
 */
function Choice({ checked, icon, label, hint, desc, disabled, onPick }: { checked: boolean; icon?: ReactNode; label: string; hint?: string; desc?: string; disabled?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className={`mi collab-choice${checked ? " on" : ""}${desc ? " two-line" : ""}`}
      disabled={disabled && !checked} onClick={() => { if (!checked) onPick(); }}>
      <i className="radio" aria-hidden="true" />
      {icon ? <span className="collab-choice-icon" aria-hidden="true">{icon}</span> : null}
      <span className="collab-choice-text">
        <span className="mi-label">{label}</span>
        {desc ? <small className="collab-choice-desc">{desc}</small> : null}
      </span>
      {hint ? <small className="mi-hint">{hint}</small> : null}
    </button>
  );
}
