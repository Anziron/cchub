import { useEffect, useState, type ReactNode } from "react";
import { Dropdown } from "./Common.tsx";
import { OLD_HUBD, type AgentInfo, type SessionChoice } from "./agents.ts";
import { collabButton, collabEfforts, collabModels, collabRows, deviceAgents, projectDevice, validModelName, type CollabRow } from "./collab.ts";
import { Icon } from "./Icon.tsx";
import type { Store } from "./store.ts";

interface Props {
  store: Store;
  /** 会话 ID；新会话页是 `NEW_DRAFT`，还没开始的侧边对话是 `side:<主对话>`（见 `store.collabChoice`）。 */
  draftKey: string;
  cwd?: string;
}

/**
 * 输入框左下角的「协同」：这个对话派活用哪个执行器、模型、强度（规矩见 `collab.ts` 开头）。
 * 没指定是灰色的“协同”；指定了是强调色的执行器名，后面淡色写模型和强度（窄了只留名字）。
 */
export function CollabMenu(props: Props) {
  const { store, draftKey } = props;
  // 按钮上要显示服务器上的指定：打开对话时读一次。
  useEffect(() => { store.loadCollab(draftKey); }, [store, draftKey]);
  const button = collabButton(store.collabChoice(draftKey));
  const label = button ? `协同：这个对话派活用 ${button.name}${button.detail ? `（${button.detail}）` : ""}` : "协同：指定这个对话派活用哪个执行器";
  return (
    <Dropdown label={label} fixed up align="left" className={`collab-trigger${button ? " on" : ""}`} menuClass="collab-panel"
      button={<>
        <Icon name="agents" size={14} />
        {button ? <><b>{button.name}</b>{button.detail ? <em>{button.detail}</em> : null}</> : <span>协同</span>}
      </>}>
      {() => <CollabPanel {...props} />}
    </Dropdown>
  );
}

/** 面板顶上：名字和一句话说明。 */
function Head() {
  return (
    <div className="collab-head">
      <b>协同</b>
      <small>这个对话要派出去的活，交给设备上的哪个执行器</small>
    </div>
  );
}

/** 面板里的提示（读取中、出错、没有可选的）。 */
function Note({ bad, action, children }: { bad?: boolean; action?: ReactNode; children: ReactNode }) {
  return <p className={`collab-note${bad ? " bad" : ""}`}><span>{children}</span>{action}</p>;
}

function CollabPanel({ store, draftKey, cwd }: Props) {
  const agents = store.agents;
  useEffect(() => { agents.ensureList(); }, [agents]);
  const device = projectDevice(cwd);
  if (!cwd) return <><Head /><Note>先选择工作区，再指定执行器。</Note></>;
  if (agents.unsupported) return <><Head /><Note bad>{OLD_HUBD}</Note></>;
  if (!device) return <><Head /><Note>这个对话的项目在服务器上。执行器只在项目所在的设备上干活，这里没有可选的。</Note></>;
  const list = agents.list;
  const reload = <button type="button" className="link-btn" onClick={() => agents.refreshList()}>重新读取</button>;
  if (!list.data) return <><Head />{list.error ? <Note bad action={reload}>{list.error}</Note> : <Note>正在读取…</Note>}</>;
  return <CollabForm store={store} draftKey={draftKey} device={device} options={deviceAgents(list.data.agents, device)} reload={reload} />;
}

function CollabForm({ store, draftKey, device, options, reload }: { store: Store; draftKey: string; device: string; options: AgentInfo[]; reload: ReactNode }) {
  const choice = store.collabChoice(draftKey);
  const saving = store.agents.sessionChoice(draftKey);
  const [picking, setPicking] = useState(false);
  const current = choice ? options.find((a) => a.exec === choice.exec) : undefined;
  const set = (value: SessionChoice | null) => store.setCollab(draftKey, value);
  const update = (patch: Partial<SessionChoice>) => { if (choice) set({ ...choice, ...patch }); };
  if (picking && choice) {
    return <ModelPicker agent={current} value={choice.model} onBack={() => setPicking(false)} onPick={(model) => { update({ model }); setPicking(false); }} />;
  }
  const efforts = choice ? collabEfforts(current, choice.effort) : [];
  return (
    <>
      <Head />
      <Choice checked={!choice} label="不指定" hint="Claude 按规矩自己决定" onPick={() => set(null)} />
      <div className="menu-title">{device} 上的执行器</div>
      {collabRows(options, choice).map((row) => (
        <Choice key={row.exec} checked={row.exec === choice?.exec} label={row.exec} hint={<RowHint row={row} />} disabled={row.disabled}
          onPick={() => set({ exec: row.exec, model: "", effort: "", fast: false })} />
      ))}
      {!options.length ? <Note action={reload}>{device} 上还没有登记执行器，在服务器上运行 cc-exec detect 后会自动登记。</Note> : null}
      {choice ? (
        <div className="collab-tune">
          <button type="button" className="collab-field" onClick={() => setPicking(true)}>
            <span>模型</span>
            <b>{choice.model || "自动"}</b>
            <Icon name="chev" size={12} />
          </button>
          {efforts.length ? (
            <div className="collab-field">
              <span>强度</span>
              <div className="seg" role="radiogroup" aria-label="强度">
                {efforts.map((e) => (
                  <button type="button" key={e.value} role="radio" aria-checked={e.value === choice.effort} className={e.value === choice.effort ? "on" : undefined} onClick={() => update({ effort: e.value })}>{e.label}</button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {saving.error ? <Note bad>保存失败：{saving.error}</Note> : null}
      <p className="menu-foot collab-foot"><Icon name="server" size={11} />{saving.saving ? "正在保存…" : "存在服务器上，换台设备打开这个对话也一样"}</p>
    </>
  );
}

/** 单选的一行：左边圆圈，右边小字。点已经选中的不再保存一次。 */
function Choice({ checked, label, hint, disabled, onPick }: { checked: boolean; label: string; hint: ReactNode; disabled?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className={`mi collab-choice${checked ? " on" : ""}`} disabled={disabled && !checked} onClick={() => { if (!checked) onPick(); }}>
      <i className="radio" aria-hidden="true" />
      <span className="mi-label">{label}</span>
      <small className="mi-hint">{hint}</small>
    </button>
  );
}

/** 执行器那一行右边：在线、离线是带颜色的小点，其余是原因。 */
function RowHint({ row }: { row: CollabRow }) {
  const dot = row.online === true ? "online" : row.online === false ? "offline" : "";
  if (!row.hint) return null;
  return <>{dot && !row.disabled ? <i className={`dot ${dot}`} /> : null}{row.hint}</>;
}

/** 点“模型”进来的列表：自动、登记表里的模型（带说明）、自己填。 */
function ModelPicker({ agent, value, onBack, onPick }: { agent?: AgentInfo; value: string; onBack: () => void; onPick: (model: string) => void }) {
  const [typing, setTyping] = useState(false);
  return (
    <>
      <button type="button" className="menu-back" onClick={onBack}><Icon name="back" size={13} />模型</button>
      {collabModels(agent, value).map((o) => (
        <button type="button" key={o.value} role="menuitemradio" aria-checked={o.value === value} onClick={() => onPick(o.value)}>
          <span><b>{o.label}</b>{o.hint ? <small>{o.hint}</small> : null}</span>
          {o.value === value ? <Icon name="check" size={14} /> : <i className="check-space" />}
        </button>
      ))}
      <div className="menu-sep" />
      {typing ? <CustomModel value={value} onSave={onPick} /> : (
        <button type="button" className="collab-custom" onClick={() => setTyping(true)}><span><b>自己填…</b><small>登记表里没有的模型名</small></span><Icon name="edit" size={13} /></button>
      )}
    </>
  );
}

/** “自己填…”：回车或离开输入框时保存。 */
function CustomModel({ value, onSave }: { value: string; onSave: (model: string) => void }) {
  const [text, setText] = useState(value);
  const ok = validModelName(text);
  const save = () => { if (ok && text !== value) onSave(text); };
  return (
    <div className="collab-input">
      <input value={text} placeholder="输入模型名，回车保存" aria-label="模型名" autoComplete="off" spellCheck={false} autoFocus
        onChange={(event) => setText(event.target.value.trim())}
        onBlur={save}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />
      {text && !ok ? <small className="pane-error">模型名只能有字母、数字和 . _ : -，最多 60 个</small> : null}
    </div>
  );
}
