import { useEffect, type ReactNode } from "react";
import { agentName, COLLAB_AUTO, OLD_HUBD, type Collab } from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { autoHint, collabButton, collabLabel, kindRows, legacyDetail } from "./collab.ts";
import { Dropdown } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import type { Store } from "./store.ts";

interface Props {
  store: Store;
  /** 会话 ID；新会话页是 `NEW_DRAFT`（空串），还没开始的侧边对话是 `side:<主对话>`（见 `store.collab`）。 */
  draftKey: string;
}

/**
 * 输入框左下角的「协同」（规矩见 `collab.ts` 开头；用户 12-15 晚按参考第 1 组定的样子）：按钮只写当前选的，
 * 点开是选单（自动 + 照实的说明、各家一行、不找、去设备页）。谁参与了写在对话里（Claude 派活、讨论的那一步）。
 */
export function CollabMenu({ store, draftKey }: Props) {
  const connected = store.connection === "connected";
  // 打开对话、连上服务器时读这个对话的限制（换台设备改过的也能看到）。
  useEffect(() => {
    if (connected) store.refreshCollab(draftKey);
  }, [store, draftKey, connected]);
  const collab = store.collab(draftKey);
  const button = collabButton(collab);
  return (
    <Dropdown label={collabLabel(collab)} fixed up align="left" className={`collab-trigger mode-${collab.mode}`} menuClass="collab-panel"
      button={<>
        {button.logo ? <AgentIcon kind={button.logo} size={14} /> : <Icon name={button.icon ?? "agents"} size={14} />}
        <span className="collab-trigger-text">{button.text}</span>
      </>}>
      {(close) => <CollabPanel store={store} draftKey={draftKey} close={close} />}
    </Dropdown>
  );
}

/** 选单里的提示（读取中、出错、旧 hubd）。 */
function Note({ bad, action, children }: { bad?: boolean; action?: ReactNode; children: ReactNode }) {
  return <p className={`collab-note${bad ? " bad" : ""}`}><span>{children}</span>{action}</p>;
}

function CollabPanel({ store, draftKey, close }: { store: Store; draftKey: string; close: () => void }) {
  const agents = store.agents;
  // 每次打开都重读：谁能用、总开关、这个对话的限制都可能在别处改过。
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
  const hint = autoHint(list.data);
  const rows = list.data ? kindRows(list.data.agents, collab) : [];
  const legacy = legacyDetail(collab);
  const toAgents = () => { close(); store.openAgents(); };
  const reload = (action: () => void) => <button type="button" className="link-btn" onClick={action}>重新读取</button>;
  return (
    <>
      <div className="menu-title">这个对话里，Claude 能找谁帮忙</div>
      <div className="collab-auto">
        <Choice checked={collab.mode === "auto"} icon={<Icon name="agents" size={15} />} label="自动" desc={hint.text} onPick={() => set(COLLAB_AUTO)} />
        {/* 按钮不能套按钮：“去打开”叠在“自动”那一行的右上角。 */}
        {hint.off ? <button type="button" className="link-btn collab-open" onClick={toAgents}>去打开</button> : null}
      </div>
      {list.error && !list.data ? <Note bad action={reload(() => agents.refreshList())}>{list.error}</Note> : null}
      {!list.data && !list.error ? <Note>正在读取…</Note> : null}
      {rows.map((r) => (
        <Choice key={r.kind} checked={r.checked} icon={<AgentIcon kind={r.kind} size={15} />} label={agentName(r.kind)} disabled={r.disabled}
          hint={r.checked && legacy ? `旧版设的 ${legacy}` : r.reason} onPick={() => set({ mode: "only", agent: r.kind, model: "", effort: "" })} />
      ))}
      {list.data && !rows.length ? <Note>登记表里还没有智能体</Note> : null}
      <Choice checked={collab.mode === "none"} icon={<Icon name="ban" size={15} />} label="不找" hint="你点名的照样找" onPick={() => set({ mode: "none" })} />
      {state.error ? <Note bad action={draft ? undefined : reload(() => store.refreshCollab(draftKey))}>{state.error}</Note> : null}
      <p className="menu-foot collab-foot"><Icon name="server" size={11} />{state.saving ? "正在保存…" : draft ? "开始对话时存到服务器" : "存在服务器上，换台设备打开这个对话也一样"}</p>
      <div className="menu-sep" />
      <button type="button" className="mi collab-manage" onClick={toAgents}>
        <Icon name="devices" size={14} className="mi-icon" />
        <span className="mi-label">去「设备」页</span>
        <Icon name="chev" size={12} className="collab-chev" />
      </button>
    </>
  );
}

/**
 * 单选的一行：圆圈、图标（自动两个人、各家的产品标志、不找是禁止）、名字；`hint` 是右边小字（用不了的原因），
 * `desc` 是名字下面一行（“自动”的说明）。用不了的变灰、点不了（已经选中的除外，好让人看到）；点已经选中的不再保存一次。
 */
function Choice({ checked, icon, label, hint, desc, disabled, onPick }: { checked: boolean; icon: ReactNode; label: string; hint?: string; desc?: string; disabled?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className={`mi collab-choice${checked ? " on" : ""}${desc ? " two-line" : ""}`}
      disabled={disabled && !checked} onClick={() => { if (!checked) onPick(); }}>
      <i className="radio" aria-hidden="true" />
      <span className="collab-choice-icon" aria-hidden="true">{icon}</span>
      <span className="collab-choice-text">
        <span className="mi-label">{label}</span>
        {desc ? <small className="collab-choice-desc">{desc}</small> : null}
      </span>
      {hint ? <small className="mi-hint">{hint}</small> : null}
    </button>
  );
}
