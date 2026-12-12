import { useEffect, useState } from "react";
import { Dropdown, MenuItem } from "./Common.tsx";
import { OLD_HUBD, type AgentInfo, type SessionChoice } from "./agents.ts";
import { collabLabel, deviceAgents, firstChoice, projectDevice, selectable, validModelName } from "./collab.ts";
import type { Store } from "./store.ts";

/** 模型下拉框里“自己填…”的值：不会和模型名撞上。 */
const CUSTOM = "\u0000custom";

interface Props {
  store: Store;
  /** 会话 ID；新会话页是 `NEW_DRAFT`，还没开始的侧边对话是 `side:<主对话>`（见 `store.collabChoice`）。 */
  draftKey: string;
  cwd?: string;
}

/** 输入框工具栏的「协同」：这个对话派活用哪个执行器、模型、强度（规矩见 `collab.ts` 开头）。 */
export function CollabMenu(props: Props) {
  const { store, draftKey } = props;
  // 按钮上要显示服务器上的指定：打开对话时读一次。
  useEffect(() => { store.loadCollab(draftKey); }, [store, draftKey]);
  const label = collabLabel(store.collabChoice(draftKey));
  return (
    <Dropdown label={label} fixed className="collab-trigger" menuClass="collab-panel"
      button={<span className="model"><span className="activity-text">{label}</span></span>}>
      {() => <CollabPanel {...props} />}
    </Dropdown>
  );
}

function CollabPanel({ store, draftKey, cwd }: Props) {
  const agents = store.agents;
  useEffect(() => { agents.ensureList(); }, [agents]);
  const device = projectDevice(cwd);
  if (!cwd) return <p className="empty">先选择工作区</p>;
  if (agents.unsupported) return <p className="empty bad">{OLD_HUBD}</p>;
  if (!device) return <p className="empty">这个对话的项目在服务器上。执行器只在项目所在的设备上干活，这里没有可选的。</p>;
  const list = agents.list;
  const reload = <button type="button" className="link-btn" onClick={() => agents.refreshList()}>重新读取</button>;
  if (!list.data) {
    return list.error ? <><p className="empty bad">{list.error}</p><div className="menu-foot">{reload}</div></> : <p className="empty">正在读取…</p>;
  }
  const options = deviceAgents(list.data.agents, device);
  if (!options.length) return <><p className="empty">{device} 上没有登记的执行器。在服务器上运行 cc-exec detect 后会自动登记。</p><div className="menu-foot">{reload}</div></>;
  return <CollabForm store={store} draftKey={draftKey} options={options} />;
}

function CollabForm({ store, draftKey, options }: { store: Store; draftKey: string; options: AgentInfo[] }) {
  const choice = store.collabChoice(draftKey);
  const saving = store.agents.sessionChoice(draftKey);
  const first = firstChoice(options);
  const current = choice ? options.find((a) => a.exec === choice.exec) : undefined;
  const set = (value: SessionChoice | null) => store.setCollab(draftKey, value);
  const update = (patch: Partial<SessionChoice>) => { if (choice) set({ ...choice, ...patch }); };
  // “自己填…”：选了它，或现在的模型名不在登记表的列表里，就显示输入框。
  const [typing, setTyping] = useState(false);
  const custom = typing || (!!choice?.model && !current?.models.some((m) => m.id === choice.model));
  return (
    <>
      <label className="collab-choice">
        <input role="switch" type="checkbox" checked={!!choice} disabled={!choice && !first} onChange={() => set(choice ? null : first)} />
        这个对话派活用下面的设置
      </label>
      <fieldset disabled={!choice}>
        <legend className="menu-title">执行器</legend>
        {options.map((a) => (
          <MenuItem key={a.key} label={a.exec} hint={agentHint(a)} checked={a.exec === choice?.exec} disabled={!choice || !selectable(a)}
            onClick={() => { if (a.exec !== choice?.exec) set({ exec: a.exec, model: "", effort: "", fast: false }); }} />
        ))}
        {choice ? <label className="field">模型
          <select value={custom ? CUSTOM : choice?.model ?? ""} disabled={!current} onChange={(event) => {
            const value = event.target.value;
            setTyping(value === CUSTOM);
            if (value !== CUSTOM) update({ model: value });
          }}>
            <option value="">自动（Claude 按难易选）</option>
            {current?.models.map((m) => <option key={m.id} value={m.id}>{m.id}{m.notes ? `（${m.notes}）` : ""}</option>)}
            <option value={CUSTOM}>自己填…</option>
          </select>
        </label> : null}
        {choice && custom ? <CustomModel value={choice?.model ?? ""} onSave={(model) => update({ model })} /> : null}
        {choice && current?.efforts.length ? (
          <label className="field">强度
            <select value={choice?.effort ?? ""} onChange={(event) => update({ effort: event.target.value })}>
              <option value="">自动（Claude 按难易定）</option>
              {current.efforts.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </label>
        ) : null}
      </fieldset>
      {saving.error ? <p className="empty bad">保存失败：{saving.error}</p> : null}
      <div className="menu-foot">
        <span>{saving.saving ? "正在保存…" : "存在服务器上，别的设备打开这个对话也看得到。派活时按它挑执行器，算你点了名。"}</span>
      </div>
    </>
  );
}

/** “自己填…”：模型名不在登记表的列表里时显示；回车或离开输入框时保存。 */
function CustomModel({ value, onSave }: { value: string; onSave: (model: string) => void }) {
  const [text, setText] = useState(value);
  const ok = validModelName(text);
  const save = () => { if (ok && text !== value) onSave(text); };
  return (
    <label className="field">模型名
      <input value={text} placeholder="输入模型名" autoComplete="off" spellCheck={false} autoFocus={!value}
        onChange={(event) => setText(event.target.value.trim())}
        onBlur={save}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />
      {text && !ok ? <small className="pane-error">模型名只能有字母、数字和 . _ : -，最多 60 个</small> : null}
    </label>
  );
}

/** 执行器那一行右边的小字：为什么不能选，或在不在线。 */
function agentHint(a: AgentInfo): string {
  if (!a.enabled) return "已停用";
  if (a.login === "未登录" || a.login === "未安装") return a.login;
  if (a.online === false) return "设备离线，派的活会排队";
  return a.online ? "在线" : "";
}
