// 「设备」页里添加、移除智能体（12-21；12-23 电脑上也能装，设计仓库 `plans/agent-tune.md` 轮 3）：左栏“＋ 添加智能体”的两层菜单、
// 智能体页“更多”里的移除。都是在它自己的专属对话里替你说一句，由 Claude 照技能 add-agent 一步步做，进度就在它那一页
// （AgentPage.tsx）。菜单里写什么在 agents.ts，有测试。
import { useState, type ReactNode } from "react";
import { addText, agentName, otherNameProblem, placeRow, removeText, toPlace, type AddPlace, type AgentInfo } from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { SaveNote } from "./AgentsParts.tsx";
import { Dropdown, MenuItem } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import type { Store } from "./store.ts";

/** “其他…”：菜单里出一个输入框和确定按钮；名字合格才能点。种类还不知道，开一个普通的新对话去查。 */
function OtherForm({ store, close }: { store: Store; close: () => void }) {
  const [name, setName] = useState("");
  const problem = otherNameProblem(name);
  const submit = () => {
    if (problem) return;
    close();
    store.newSession(`${addText("server", name)}（技能 add-agent）`, "/home", store.defaultModel ?? "", store.defaultEffort);
  };
  return (
    <form className="ag-add-other" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <input autoFocus aria-label="智能体的名字" placeholder="写它的官方名字" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn solid" disabled={!!problem}>确定</button>
    </form>
  );
}

/** 菜单里的一行：图标、名字，下面一行小字。 */
function Line({ icon, label, hint, disabled, onClick }: { icon: ReactNode; label: string; hint: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="mi ag-add-item" disabled={disabled} onClick={onClick}>
      {icon}
      <span className="mi-label">{label}{hint ? <small>{hint}</small> : null}</span>
    </button>
  );
}

/** 先选装在哪，再选哪一家；“其他…”只能装在服务器上。 */
function AddMenu({ store, places, close }: { store: Store; places: AddPlace[]; close: () => void }) {
  const [at, setAt] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const place = places.find((p) => p.device === at);
  if (!place) return places.map((p) => <Line key={p.device} {...placeRow(p)} icon={<Icon name={p.device === "server" ? "server" : "devices"} size={16} />} onClick={() => setAt(p.device)} />);
  return (
    <>
      <button type="button" className="menu-back" onClick={() => setAt(null)}><Icon name="back" size={13} />{toPlace(place.device)}</button>
      {place.kinds.map((k) => <Line key={k.kind} icon={<AgentIcon kind={k.kind} size={16} />} label={k.shown} hint={k.note} disabled={!k.ready} onClick={() => { close(); store.addAgent(`${place.device}/${k.kind}`, k.shown); }} />)}
      {place.device !== "server" ? null : other ? <OtherForm store={store} close={close} /> : <MenuItem icon="plus" label="其他…" onClick={() => setOther(true)} />}
    </>
  );
}

/** 左栏最下面的“＋ 添加智能体”；旧服务器没给能装在哪就不显示。 */
export function AddAgent({ store }: { store: Store }) {
  const places = store.agents.list.data?.places;
  if (!places) return null;
  return (
    <div className="ag-add">
      <Dropdown label="添加智能体" fixed up align="left" className="ag-add-dd" menuClass="ag-add-menu" button={<><Icon name="plus" size={14} /><span>添加智能体</span></>}>
        {(close) => <AddMenu store={store} places={places} close={close} />}
      </Dropdown>
      <SaveNote store={store} path="adding" />
    </div>
  );
}

/** 智能体页顶上的“更多”：服务器上的能移除。要删什么由 Claude 列出来给你点头，这里不另问一遍。 */
export function RemoveMenu({ store, agent }: { store: Store; agent: AgentInfo }) {
  if (!agent.removable) return null;
  return (
    <Dropdown label="更多" fixed className="ag-row-more" button={<Icon name="more" size={15} />}>
      {(close) => <MenuItem icon="close" danger label="从服务器上移除" onClick={() => { close(); store.tellAgent(agent.key, removeText(agentName(agent.exec))); }} />}
    </Dropdown>
  );
}
