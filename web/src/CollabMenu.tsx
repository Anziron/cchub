import { useEffect, useState, type ReactNode } from "react";
import { agoText, COLLAB_AUTO, deviceName, OLD_HUBD, taskTitle, type Collab, type Participant } from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { StatusIcon } from "./AgentsParts.tsx";
import { collabButton, collabIcon, collabLabel, collabMode, execTick, kindRows, personStatus } from "./collab.ts";
import { Dropdown } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import type { Thread } from "./model.ts";
import type { Store } from "./store.ts";

interface Props {
  store: Store;
  /** 会话 ID；新会话页是 `NEW_DRAFT`，还没开始的侧边对话是 `side:<主对话>`（见 `store.collab`）。 */
  draftKey: string;
  /** 会话的对话内容：Claude 跑了 `cc-exec`、一轮结束时重读参与者（`execTick`）。草稿没有。 */
  thread?: Thread;
}

/** 面板里最多列几个参与者，多的去设备页看。 */
const PEOPLE_MAX = 6;

/**
 * 输入框左下角的「协同」（规矩见 `collab.ts` 开头；用户 12-12 晚定的样子）：按钮显示这个对话里参与过的智能体，
 * 没人参与是灰色“协同”；图标跟着限制（自动、只用某一个、不找）。面板列参与者、设限制，底部去「设备」页。
 */
export function CollabMenu({ store, draftKey, thread }: Props) {
  const tick = thread ? execTick(thread) : "";
  const connected = store.connection === "connected";
  // 打开对话、连上服务器、Claude 跑了 cc-exec、一轮结束：重读参与者和限制。
  useEffect(() => {
    if (connected) store.refreshCollab(draftKey);
  }, [store, draftKey, tick, connected]);
  const collab = store.collab(draftKey);
  const people = store.participants(draftKey);
  const button = collabButton(people);
  return (
    <Dropdown label={collabLabel(collab, people)} fixed up align="left" className={`collab-trigger${button ? " on" : ""} mode-${collab.mode}`} menuClass="collab-panel"
      button={<>
        <Icon name={collabIcon(collab)} size={14} />
        {button ? <b>{button.text}</b> : <span>协同</span>}
        {button?.running ? <i className="collab-live" aria-hidden="true" /> : null}
      </>}>
      {(close) => <CollabPanel store={store} draftKey={draftKey} close={close} />}
    </Dropdown>
  );
}

/** 面板顶上：名字和一句话说明。 */
function Head() {
  return (
    <div className="collab-head">
      <b>协同</b>
      <small>谁参与了这个对话，Claude 能找谁</small>
    </div>
  );
}

/** 面板里的提示（读取中、出错、旧 hubd）。 */
function Note({ bad, action, children }: { bad?: boolean; action?: ReactNode; children: ReactNode }) {
  return <p className={`collab-note${bad ? " bad" : ""}`}><span>{children}</span>{action}</p>;
}

function CollabPanel({ store, draftKey, close }: { store: Store; draftKey: string; close: () => void }) {
  const agents = store.agents;
  const [picking, setPicking] = useState(false);
  useEffect(() => { agents.ensureList(); }, [agents]);
  if (agents.unsupported) return <><Head /><Note bad>{OLD_HUBD}</Note></>;
  const collab = store.collab(draftKey);
  const state = agents.sessionState(draftKey);
  const set = (value: Collab) => store.setCollab(draftKey, value);
  if (picking) {
    return <OnlyPicker store={store} collab={collab} onBack={() => setPicking(false)} onPick={(kind) => { set({ mode: "only", agent: kind, model: "", effort: "" }); setPicking(false); }} />;
  }
  const reload = <button type="button" className="link-btn" onClick={() => store.refreshCollab(draftKey)}>重新读取</button>;
  const people = store.participants(draftKey);
  const draft = !draftKey || draftKey.startsWith("side:");
  return (
    <>
      <Head />
      <div className="menu-title">这个对话里</div>
      {people.length ? (
        <ul className="collab-people">
          {people.slice(0, PEOPLE_MAX).map((p) => <Person key={p.agent} p={p} onOpen={() => { close(); store.openAgents(p.agent); }} />)}
          {people.length > PEOPLE_MAX ? <li className="collab-more">还有 {people.length - PEOPLE_MAX} 个，在「设备」页看</li> : null}
        </ul>
      ) : (
        <p className="collab-empty">{state.loading && !state.loaded ? "正在读取…" : "还没有智能体参与。Claude 派活或讨论后会列在这里。"}</p>
      )}
      {state.error ? <Note bad action={draft ? undefined : reload}>{state.error}</Note> : null}
      <div className="menu-sep" />
      <Choice checked={collab.mode === "auto"} label="自动" hint="Claude 自己挑" onPick={() => set(COLLAB_AUTO)} />
      <button type="button" role="menuitemradio" aria-checked={collab.mode === "only"} className={`mi collab-choice collab-only${collab.mode === "only" ? " on" : ""}`} onClick={() => setPicking(true)}>
        <i className="radio" aria-hidden="true" />
        <span className="mi-label">{collab.mode === "only" ? collabMode(collab) : "只用…"}</span>
        <Icon name="chev" size={12} className="collab-chev" />
      </button>
      <Choice checked={collab.mode === "none"} label="不找" hint="这个对话不找别的智能体" onPick={() => set({ mode: "none" })} />
      <p className="menu-foot collab-foot"><Icon name="server" size={11} />{state.saving ? "正在保存…" : draft ? "开始对话时存到服务器" : "存在服务器上，换台设备打开这个对话也一样"}</p>
      <div className="menu-sep" />
      <button type="button" className="mi collab-manage" onClick={() => { close(); store.openAgents(); }}>
        <Icon name="devices" size={14} className="mi-icon" />
        <span className="mi-label">去「设备」页管理</span>
        <Icon name="chev" size={12} className="collab-chev" />
      </button>
    </>
  );
}

/** 参与者一行：产品标志、名字、状态图标和状态（用户 12-15 定只留这些，标志是同一天晚上加的）；点开看在哪台、什么活、多久以前、任务，和“去设备页”。 */
function Person({ p, onOpen }: { p: Participant; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const status = personStatus(p);
  const title = taskTitle({ task: p.task, id: p.task_type || p.agent });
  const facts = [deviceName(p.device), p.task_type || "派活", agoText(p.updated), p.count > 1 ? `共 ${p.count} 次` : ""].filter(Boolean).join(" · ");
  return (
    <li className={open ? "open" : undefined}>
      <button type="button" className="collab-person" aria-expanded={open} onClick={() => setOpen(!open)}>
        <AgentIcon kind={p.exec || p.agent} />
        <b>{p.exec}</b>
        <StatusIcon status={status.icon} />
        <span className={`collab-person-status tone-${status.tone}`}>{status.text}</span>
        <Icon name="down" size={12} className="collab-chev" />
      </button>
      {open ? (
        <div className="collab-person-more">
          <span>{facts}</span>
          <span className="collab-person-task">{title}</span>
          <button type="button" className="link-btn" onClick={onOpen}>去「设备」页看它</button>
        </div>
      ) : null}
    </li>
  );
}

/** 单选的一行：左边圆圈（“只用…”里后面跟产品标志），右边小字。点已经选中的不再保存一次。 */
function Choice({ checked, label, hint, icon, disabled, onPick }: { checked: boolean; label: string; hint: ReactNode; icon?: ReactNode; disabled?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className={`mi collab-choice${checked ? " on" : ""}`} disabled={disabled && !checked} onClick={() => { if (!checked) onPick(); }}>
      <i className="radio" aria-hidden="true" />
      {icon}
      <span className="mi-label">{label}</span>
      <small className="mi-hint">{hint}</small>
    </button>
  );
}

/** “只用…”点进来：按种类列，每行只写名字，用不了的写一个原因（用户 12-15 定）；选了就存、回到面板。 */
function OnlyPicker({ store, collab, onBack, onPick }: { store: Store; collab: Collab; onBack: () => void; onPick: (kind: string) => void }) {
  const list = store.agents.list;
  const rows = list.data ? kindRows(list.data.agents, collab) : [];
  const reload = <button type="button" className="link-btn" onClick={() => store.agents.refreshList()}>重新读取</button>;
  const legacy = collab.mode === "only" ? [collab.model, collab.effort].filter(Boolean).join(" · ") : "";
  return (
    <>
      <button type="button" className="menu-back" onClick={onBack}><Icon name="back" size={13} />只用哪一个</button>
      {!list.data ? (list.error ? <Note bad action={reload}>{list.error}</Note> : <Note>正在读取…</Note>) : null}
      {rows.map((r) => <Choice key={r.kind} checked={r.checked} label={r.kind} hint={r.reason} icon={<AgentIcon kind={r.kind} />} disabled={r.disabled} onPick={() => onPick(r.kind)} />)}
      {list.data && !rows.length ? <Note>登记表里还没有智能体，去「设备」页看看。</Note> : null}
      <p className="menu-foot collab-foot">{legacy ? `旧版设的模型、强度（${legacy}）改选后就不再用；` : "模型、强度由托管定，"}要换在对话里说</p>
    </>
  );
}
