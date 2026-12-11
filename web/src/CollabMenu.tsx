import { useEffect, useState } from "react";
import { Dropdown, MenuItem } from "./Common.tsx";
import { collabLabel, executorDefaults, validModelName, type CollabSetting, type Executor } from "./collab.ts";
import type { Store } from "./store.ts";

interface Props {
  store: Store;
  draftKey: string;
  cwd?: string;
}

export function CollabMenu(props: Props) {
  const setting = props.store.collabSetting(props.draftKey, props.cwd);
  const label = setting?.enabled ? `协同 ${collabLabel(setting)}` : "协同";
  return (
    <Dropdown label={label} fixed className="collab-trigger" menuClass="collab-panel"
      button={<span className="model"><span className="activity-text">{label}</span></span>}>
      {() => <CollabPanel key={props.cwd} {...props} />}
    </Dropdown>
  );
}

function CollabPanel({ store, draftKey, cwd }: Props) {
  const setting = store.collabSetting(draftKey, cwd);
  const state = cwd ? store.collabOptions.get(cwd) : undefined;
  const [custom, setCustom] = useState<string | null>(null);
  useEffect(() => { if (cwd) store.requestCollabOptions(cwd); }, [store, cwd]);
  if (!cwd) return <p className="empty">先选择工作区，再读取协同选项</p>;
  if (!state || "loading" in state) return <p className="empty">正在读取…</p>;
  const reload = <button type="button" className="link-btn" onClick={() => store.requestCollabOptions(cwd, true)}>重新读取</button>;
  if ("error" in state) return <><p className="pane-error">{state.error}</p><div className="menu-foot">{reload}</div></>;

  const executors = state.executors;
  const first = executors.find(e => e.available);
  const executor = setting ? executors.find(e => e.id === setting.executor) : first;
  const enabled = !!setting?.enabled;
  const model = setting?.model ?? "auto";
  const isCustom = custom !== null || (model !== "auto" && !executor?.models.some(m => m.id === model));
  const value = custom ?? model;
  const update = (change: Partial<CollabSetting>) => {
    if (setting) store.setCollab(draftKey, { ...setting, ...change });
  };
  function toggle() {
    if (enabled || (setting && executor?.available)) update({ enabled: !enabled });
    else if (first) store.setCollab(draftKey, executorDefaults(first));
  }
  function selectExecutor(next: Executor) {
    if (setting?.executor === next.id) return;
    setCustom(null);
    store.setCollab(draftKey, executorDefaults(next));
  }
  return (
    <>
      <label className="collab-choice"><input role="switch" type="checkbox" checked={enabled} disabled={!enabled && !first} onChange={toggle} />这个对话按下面的设置派活</label>
      <fieldset disabled={!enabled}>
        <legend className="menu-title">执行器</legend>
        {executors.map(e => <MenuItem key={e.id} label={e.name} hint={e.note} checked={e.id === executor?.id} disabled={!enabled || !e.available}
          onClick={() => selectExecutor(e)} />)}
        <label className="field">模型
          <select value={isCustom ? "" : model} disabled={!executor?.available} onChange={event => {
            const id = event.target.value;
            setCustom(id ? null : "");
            if (id) update({ model: id });
          }}>
            <option value="auto">自动（Claude 按难易自己选）</option>
            {executor?.models.map(m => <option key={m.id} value={m.id}>{m.id}{m.note && `（${m.note}）`}</option>)}
            <option value="">自己填…</option>
          </select>
        </label>
        {isCustom && <label className="field">模型名
          <input value={value} placeholder="输入模型名" autoComplete="off" disabled={!executor?.available}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
            onChange={event => {
              const name = event.target.value;
              setCustom(name);
              if (validModelName(name)) update({ model: name });
            }} />
          {!validModelName(value) && <small className="pane-error">模型名只能有字母、数字和 . _ -</small>}
        </label>}
        {!!executor?.efforts.length && <label className="field">强度
          <select value={setting?.effort ?? executor.defaultEffort ?? ""} disabled={!executor.available} onChange={event => update({ effort: event.target.value || undefined })}>
            {!executor.defaultEffort && <option value="">默认</option>}
            {executor.efforts.map(e => <option key={e}>{e}</option>)}
          </select>
        </label>}
        <label className="collab-choice"><input type="checkbox" role="switch" checked={!!(executor?.fast && (setting?.fast ?? executor.defaultFast))}
          disabled={!executor?.available || !executor.fast} onChange={event => update({ fast: event.target.checked })} />fast
          {!executor?.fast && <small>这个执行器不支持</small>}
        </label>
      </fieldset>
      <div className="menu-foot"><span>列表来自服务器上次检测（{executor?.detectedAt ?? executors[0]?.detectedAt ?? "暂无记录"}）。要更新，让 Claude 运行 cc-exec detect。</span>{reload}</div>
    </>
  );
}
