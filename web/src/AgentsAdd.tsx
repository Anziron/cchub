// 「设备」页里添加 / 移除服务器上的智能体（12-21）：左栏“＋ 添加智能体”菜单、服务器那一组下面的“添加中”行、详情里的“移除”确认框。
// 添加和移除都是开一个新对话，由 Claude 照技能 add-agent 一步步做（界面不自己装、不自己删）；开出来以后把会话编号记到服务器上，
// 设备页的“看过程”才跳得回去。判断（菜单怎么排、超过一天算放弃、对话里写什么）在 agents.ts，有测试。
import { useState } from "react";
import {
  addingRows, addMenuItems, addSessionText, agentName, otherNameProblem, removeSessionText,
  type AgentInfo, type AgentList,
} from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { Dropdown, MenuItem } from "./Common.tsx";
import { Modal } from "./Dialogs.tsx";
import { Icon } from "./Icon.tsx";
import type { Store } from "./store.ts";

/** 新对话的工作区：服务器上的智能体不属于哪个项目，放在家目录。 */
const HOME = "/home";

/** 开一个新对话（模型和强度和新对话页的默认一样），返回会话编号。 */
function open(store: Store, text: string): string {
  return store.newSession(text, HOME, store.defaultModel ?? "", store.defaultEffort);
}

/** “其他…”：菜单里出一个输入框和确定按钮；名字合格才能点。 */
function OtherForm({ store, close }: { store: Store; close: () => void }) {
  const [name, setName] = useState("");
  const problem = otherNameProblem(name);
  const submit = () => {
    if (problem) return;
    close();
    open(store, addSessionText(name));
  };
  return (
    <form className="ag-add-other" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <input autoFocus aria-label="智能体的名字" placeholder="写它的官方名字" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn solid" disabled={!!problem}>确定</button>
    </form>
  );
}

/** 添加菜单里的内容：列各家，最后一项“其他…”（点了换成输入框）。 */
function AddMenu({ store, data, close }: { store: Store; data: AgentList; close: () => void }) {
  const [other, setOther] = useState(false);
  const items = addMenuItems(data.addable, data.agents);
  const pick = (kind: string, shown: string) => {
    close();
    const session = open(store, addSessionText(shown));
    store.agents.addingSession(kind, session);
  };
  return (
    <>
      {items.map((i) => (
        <button key={i.kind} type="button" role="menuitem" className="mi ag-add-item" disabled={i.disabled} onClick={() => pick(i.kind, i.shown)}>
          <AgentIcon kind={i.kind} size={16} />
          <span className="mi-label">{i.shown}</span>
          {i.note ? <small className="mi-hint">{i.note}</small> : null}
        </button>
      ))}
      {other ? <OtherForm store={store} close={close} /> : <MenuItem icon="plus" label="其他…" onClick={() => setOther(true)} />}
    </>
  );
}

/** 左栏最下面的“＋ 添加智能体”；旧服务器没给 `addable` 就不显示。 */
export function AddAgent({ store, data }: { store: Store; data: AgentList | null }) {
  if (!data || data.addable === null) return null;
  return (
    <div className="ag-add">
      <Dropdown label="添加智能体" fixed up align="left" className="ag-add-dd" menuClass="ag-add-menu" button={<><Icon name="plus" size={14} /><span>添加智能体</span></>}>
        {(close) => <AddMenu store={store} data={data} close={close} />}
      </Dropdown>
    </div>
  );
}

/** 服务器那一组下面的“添加中”行：有会话编号的点了切过去看过程，没有的只写状态。 */
export function AddingLines({ store, data }: { store: Store; data: AgentList }) {
  return (
    <>
      {addingRows(data.adding).map((r) => {
        const body = (
          <>
            <span className="ag-row-icon"><AgentIcon kind={r.kind} size={18} /></span>
            <span className="name">
              <span className="title">{r.shown}</span>
              <small className={r.stale ? "stale" : undefined}>{r.text}</small>
            </span>
          </>
        );
        return r.session ? (
          <button key={r.kind} type="button" className="row ag-row ag-adding" title="看添加的过程" onClick={() => store.select(r.session)}>{body}</button>
        ) : (
          <div key={r.kind} className="row ag-row ag-adding static">{body}</div>
        );
      })}
    </>
  );
}

/** 详情顶上的“更多”菜单：服务器上的智能体能“移除”（先确认，再开对话）。 */
export function RemoveMenu({ store, agent }: { store: Store; agent: AgentInfo }) {
  const [asking, setAsking] = useState(false);
  if (!agent.removable) return null;
  const shown = agentName(agent.exec);
  return (
    <>
      <Dropdown label="更多" fixed className="ag-row-more" button={<Icon name="more" size={15} />}>
        {(close) => <MenuItem icon="close" danger label="从服务器上移除…" onClick={() => { close(); setAsking(true); }} />}
      </Dropdown>
      {asking ? (
        <Modal title={`从服务器上移除 ${shown}？`} onClose={() => setAsking(false)} className="ag-undo">
          <p className="help first">从服务器上移除 {shown}？会开一个对话，由 Claude 卸载它、删掉它的账户和登记，删之前还会再问你一次。</p>
          <div className="actions end">
            <button type="button" className="btn quiet" onClick={() => setAsking(false)}>取消</button>
            <button type="button" className="btn solid danger" onClick={() => { setAsking(false); open(store, removeSessionText(shown)); }}>移除</button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
