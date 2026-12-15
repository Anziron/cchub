// 「设备」配置页共用的小零件：开关、保存提示、标签、分组卡片、一行事实、第一层的行、第二层的标题、单选行、派活状态图标、设备颜色。
// 总览和左栏在 AgentsPane.tsx，智能体详情在 AgentDetail.tsx，派活记录在 AgentsLog.tsx，托管在 AgentsManaged.tsx，
// 讨论原话在 AgentsTalk.tsx；派活状态图标「协同」面板的参与者也用。
import type { ReactNode } from "react";
import type { Tone } from "./agents.ts";
import { deviceColorMap } from "./deviceColors.ts";
import { Icon } from "./Icon.tsx";
import { assignDeviceColors } from "./sidebar.ts";
import type { Store } from "./store.ts";

/** 设备颜色：先按会话栏同一套分配（颜色不跟着页面跳），登记表里有而会话里没有的设备按名字补。 */
export function useColors(store: Store, devices: string[]): Map<string, number> {
  const base = deviceColorMap(store);
  const missing = devices.filter((d) => !base.has(d));
  return missing.length ? assignDeviceColors([...base.keys(), ...devices]) : base;
}

export function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`ag-switch${on ? " on" : ""}`} disabled={disabled} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

/** 某个路径的保存状态：保存中、失败原因（就近显示，可以关掉）。 */
export function SaveNote({ store, path }: { store: Store; path: string }) {
  const state = store.agents.saveState(path);
  if (state.saving) return <span className="ag-save" role="status">保存中…</span>;
  if (state.error) {
    return (
      <span className="ag-save bad" role="alert">
        {state.error}
        <button type="button" onClick={() => store.agents.dismissSave(path)}>知道了</button>
      </span>
    );
  }
  return null;
}

export function Tag({ tone = "muted", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`ag-tag ${tone}`}>{children}</span>;
}

/** 一组内容：卡片外面的小标题（右边可带说明或操作），内容默认放进卡片；`plain` 的不加卡片（列表自己排）。 */
export function Section({ title, aside, plain, children }: { title: string; aside?: ReactNode; plain?: boolean; children: ReactNode }) {
  return (
    <section className="ag-section">
      <header className="ag-section-head"><h3>{title}</h3>{aside ? <span className="ag-aside">{aside}</span> : null}</header>
      {plain ? children : <div className="ag-card">{children}</div>}
    </section>
  );
}

const STATUS_ICONS: Record<string, string> = { done: "check", failed: "close", queued: "clock" };

/** 派活状态图标：进行中转圈，排队是时钟，完成对勾，失败叉，过期、撤销和不认识的是横线。 */
export function StatusIcon({ status }: { status?: string }) {
  if (status === "started") return <span className="ag-status started" aria-hidden="true"><i /></span>;
  const name = (status && STATUS_ICONS[status]) || "minus";
  return <span className={`ag-status ${status ?? "unknown"}`} aria-hidden="true"><Icon name={name} size={12} /></span>;
}

/** 卡片里的一行事实：左边名字，右边内容（不是控件）。 */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ag-fact">
      <span className="ag-fact-label">{label}</span>
      <div className="ag-fact-value">{children}</div>
    </div>
  );
}

/** 第一层的一行：名字 … 当前值 >，手动改过的标“手动”（托管着的不标，用户 12-15 定）；点了在右边原地打开第二层。 */
export function ItemRow({ label, value, manual, muted, onOpen }: { label: string; value: string; manual?: boolean; muted?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="ag-item" onClick={onOpen}>
      <span className="ag-item-label">{label}</span>
      <span className={`ag-item-value${muted ? " muted" : ""}`}>{value}</span>
      {manual ? <span className="ag-manual" title="你改过，托管不再动它">手动</span> : null}
      <Icon name="chev" size={12} />
    </button>
  );
}

/** 第二层顶上：标题和一句说明。 */
export function LayerHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="ag-layer-head">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
    </header>
  );
}

/** 单选的一行（第二层选默认模型、强度）：左边圆圈，名字和说明，右边小标签；点已经选中的不再保存一次。 */
export function ChoiceRow({ checked, disabled, label, hint, tags, mono, onPick }: {
  checked: boolean; disabled?: boolean; label: string; hint?: ReactNode; tags?: ReactNode; mono?: boolean; onPick: () => void;
}) {
  return (
    <button type="button" role="radio" aria-checked={checked} className={`ag-choice${checked ? " on" : ""}`} disabled={disabled} onClick={() => { if (!checked) onPick(); }}>
      <i className="ag-radio" aria-hidden="true" />
      <span className="ag-choice-text">
        <b className={mono ? "mono" : undefined}>{label}</b>
        {hint ? <small>{hint}</small> : null}
      </span>
      {tags}
    </button>
  );
}
