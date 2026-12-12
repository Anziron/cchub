/**
 * 输入框「协同」面板的纯逻辑：对话里手动指定这个对话派活用哪个执行器、模型、强度（设计 D11，接手 PR #36）。
 *
 * 指定存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`），别的设备打开同一个
 * 对话也看得到。用法在服务器那边：会话里的 `cc-exec run` 按它挑执行器（手动的优先）、钩子把它当成用户点了名、
 * 每条用户消息前由钩子告诉 Claude 现在的指定（agent-config 的 `collab-context`）。所以消息里不再带标签。
 * 面板是单选列表：第一行“不指定”（存 null），下面是项目所在设备的执行器，点了就存；不能选的也列出来、写明原因。
 * 模型、强度选“自动”时存空串：`cc-exec` 用 Claude 在命令行写的 `-m` / `-e`，没写才用登记表的默认。
 * 新会话页和还没开始的侧边对话还没有会话 ID：选的先记在窗口里，开会话时先存到新 ID 上再启动（`store.ts`）。
 */
import type { AgentInfo, SessionChoice } from "./agents.ts";

/** 项目在哪台设备上（`/mnt/<设备>/…`）。服务器上的目录没有设备执行器：执行器只在项目所在的设备上干活。 */
export function projectDevice(cwd: string | undefined): string | null {
  const parts = (cwd ?? "").split("/").filter(Boolean);
  return parts[0] === "mnt" && parts[1] ? parts[1] : null;
}

/** 这台设备上登记的执行器，按登记表的顺序；不能选的也列出来，看得到为什么不能选。 */
export function deviceAgents(agents: AgentInfo[], device: string): AgentInfo[] {
  return agents.filter((a) => a.device === device);
}

/** 能不能选：启用了、没说没装或没登录（没检测过的让选，`cc-exec` 派的时候会再查）。 */
export function selectable(agent: AgentInfo): boolean {
  return agent.enabled && agent.login !== "未登录" && agent.login !== "未安装";
}

/** 面板里的一个执行器：右边的小字说为什么不能选，或在不在线（`online` 给小圆点上色）。 */
export interface CollabRow {
  exec: string;
  hint: string;
  disabled: boolean;
  online: boolean | null;
}

function rowHint(a: AgentInfo): string {
  if (!a.enabled) return "已停用";
  if (a.login === "未登录" || a.login === "未安装") return a.login;
  if (a.online === false) return "设备离线，派的活会排队";
  return a.online ? "在线" : "";
}

/** 面板的执行器行：这台设备上登记的执行器；指定的执行器已不在登记表时也列出来（标明），好改成别的或“不指定”。 */
export function collabRows(options: AgentInfo[], choice: SessionChoice | null): CollabRow[] {
  const rows: CollabRow[] = options.map((a) => ({ exec: a.exec, hint: rowHint(a), disabled: !selectable(a), online: a.online }));
  if (choice && !options.some((a) => a.exec === choice.exec)) rows.push({ exec: choice.exec, hint: "登记表里没有了", disabled: false, online: null });
  return rows;
}

export interface CollabOption {
  value: string;
  label: string;
  hint?: string;
}

/** 模型列表：“自动”（空串）、登记表里的模型和说明；自己填的不在列表里也列出来。 */
export function collabModels(agent: AgentInfo | undefined, current: string): CollabOption[] {
  const models = agent?.models ?? [];
  const options = [{ value: "", label: "自动", hint: "Claude 按难易选" }, ...models.map((m) => ({ value: m.id, label: m.id, hint: m.notes }))];
  if (current && !models.some((m) => m.id === current)) options.push({ value: current, label: current, hint: "自己填的" });
  return options;
}

/** 强度档位：“自动”（空串）和执行器支持的强度；不支持强度的没有档位。登记表变了，现在选的也留着。 */
export function collabEfforts(agent: AgentInfo | undefined, current: string): CollabOption[] {
  const efforts = agent?.efforts ?? [];
  if (!efforts.length && !current) return [];
  const options = [{ value: "", label: "自动" }, ...efforts.map((e) => ({ value: e, label: e }))];
  if (current && !efforts.includes(current)) options.push({ value: current, label: current });
  return options;
}

/** 工具栏按钮：没指定是 null（按钮写“协同”）；指定了是执行器名和淡色的细节（模型、强度，“自动”的不写）。 */
export function collabButton(choice: SessionChoice | null): { name: string; detail: string } | null {
  if (!choice) return null;
  return { name: choice.exec, detail: [choice.model, choice.effort].filter(Boolean).join(" · ") };
}

/** 自己填的模型名：和服务器上 `cc-agents` 的规矩一样（1～60 个字母、数字或 `. _ : -`）。 */
export function validModelName(name: string): boolean {
  return /^[A-Za-z0-9._:-]{1,60}$/.test(name);
}
