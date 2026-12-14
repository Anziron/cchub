// 「设备」配置页共用的小零件：开关、保存提示、标签、分组卡片、设置行、派活状态图标、数字卡片、档位按钮、设备颜色。
// 总览和左栏在 AgentsPane.tsx，执行器详情在 AgentDetail.tsx，派活记录在 AgentsLog.tsx，托管在 AgentsManaged.tsx，讨论原话在 AgentsTalk.tsx；
// 派活状态图标「协同」面板的参与者也用。
import type { ReactNode } from "react";
import type { StatTile, Tone } from "./agents.ts";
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

/** 卡片里的一行设置：左边名字和说明，右边控件。 */
export function Setting({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="ag-setting">
      <div className="ag-setting-text"><b>{label}</b>{note ? <small>{note}</small> : null}</div>
      <div className="ag-setting-ctl">{children}</div>
    </div>
  );
}

const STATUS_ICONS: Record<string, string> = { done: "check", failed: "close", queued: "clock" };

/** 派活状态图标：进行中转圈，排队是时钟，完成对勾，失败叉，过期、撤销和不认识的是横线。 */
export function StatusIcon({ status }: { status?: string }) {
  if (status === "started") return <span className="ag-status started" aria-hidden="true"><i /></span>;
  const name = (status && STATUS_ICONS[status]) || "minus";
  return <span className={`ag-status ${status ?? "unknown"}`} aria-hidden="true"><Icon name={name} size={12} /></span>;
}

/** 一排数字卡片（近 30 天的成绩）。 */
export function Tiles({ tiles }: { tiles: StatTile[] }) {
  return (
    <div className="ag-tiles">
      {tiles.map((t) => (
        <div key={t.label} className={`ag-tile${t.tone ? ` ${t.tone}` : ""}`}>
          <b>{t.value}</b>
          <span>{t.label}{t.hint ? <small>{t.hint}</small> : null}</span>
        </div>
      ))}
    </div>
  );
}

/** 档位按钮（默认强度，`.seg`）。 */
export function Seg({ value, options, label, disabled, onChange }: { value: string; options: { value: string; label: string }[]; label: string; disabled?: boolean; onChange: (value: string) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button type="button" key={o.value} role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : undefined} disabled={disabled} onClick={() => { if (o.value !== value) onChange(o.value); }}>{o.label}</button>
      ))}
    </div>
  );
}
