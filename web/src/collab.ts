/**
 * 输入框「协同」面板的纯逻辑：对话里手动指定这个对话派活用哪个执行器、模型、强度（设计 D11，接手 PR #36）。
 *
 * 指定存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`），别的设备打开同一个
 * 对话也看得到。用法在服务器那边：会话里的 `cc-exec run` 按它挑执行器（手动的优先）、钩子把它当成用户点了名、
 * 每条用户消息前由钩子告诉 Claude 现在的指定（agent-config 的 `collab-context`）。所以消息里不再带标签。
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

/** 打开开关时的默认：第一个能选的执行器，模型和强度自动。没有能选的就是 null。 */
export function firstChoice(agents: AgentInfo[]): SessionChoice | null {
  const agent = agents.find(selectable);
  return agent ? { exec: agent.exec, model: "", effort: "", fast: false } : null;
}

/** 工具栏按钮上的字。 */
export function collabLabel(choice: SessionChoice | null): string {
  if (!choice) return "协同";
  return `协同 ${choice.exec} · ${choice.model || "自动"} · ${choice.effort || "强度自动"}`;
}

/** 自己填的模型名：和服务器上 `cc-agents` 的规矩一样（1～60 个字母、数字或 `. _ : -`）。 */
export function validModelName(name: string): boolean {
  return /^[A-Za-z0-9._:-]{1,60}$/.test(name);
}
