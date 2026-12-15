/**
 * 输入框「协同」的纯逻辑（设计 D11；样子是用户 12-15 晚按参考第 1 组定的，方案 `plans/agents-collab.md`）：
 * 按钮只写当前选的（自动 / 某一个 / 不找），点开是选单：“自动”在最上，下面一行照实写它会怎么做（总开关关着就是
 * “点名才找”），往下各家一行（用不了的写原因），再往下“不找”。谁参与了不在这里，写在对话里 Claude 派活、讨论的那一步。
 * 限制存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`）：自动（不存）、只用某一个
 * （种类或 `<设备>/<种类>`）、这个对话不找别的智能体。服务器按它挑人和把关，每条用户消息前由钩子告诉 Claude
 * （agent-config 的 `collab-context`）；用户在消息里点名的不受“不找”限制。模型、强度不在这里选（要换在对话里说），
 * 12-12 的旧 exe 存过的照样显示。新会话页和还没开始的侧边对话还没有会话 ID：选的先记在窗口里，开会话时先存到新 ID 上
 * 再启动（`store.ts`）。
 */
import { agentName, agentText, type AgentInfo, type AgentList, type Collab } from "./agents.ts";

/** `<设备>/<种类>` 或种类 → 种类。 */
export const kindOf = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

/** 按钮：自动是两个人的图标加“自动”，只用某一个是它的产品标志（`logo` 是种类）和名字，不找是禁止图标加“不找”。 */
export function collabButton(c: Collab): { text: string; icon: "agents" | "ban" | null; logo: string | null } {
  if (c.mode === "only") return { text: agentName(kindOf(c.agent)), icon: null, logo: kindOf(c.agent) };
  return c.mode === "none" ? { text: "不找", icon: "ban", logo: null } : { text: "自动", icon: "agents", logo: null };
}

/** 旧 exe 存的模型、强度（新界面不再选）。 */
export const legacyDetail = (c: Collab): string => (c.mode === "only" ? [c.model, c.effort].filter(Boolean).join(" · ") : "");

/** 按钮的悬停说明：只说限制。 */
export function collabLabel(c: Collab): string {
  if (c.mode === "none") return "协同：这个对话不找别的智能体";
  if (c.mode === "auto") return "协同：自动";
  const detail = legacyDetail(c);
  return `协同：只用 ${agentText(c.agent)}${detail ? `（${detail}）` : ""}`;
}

const usable = (a: AgentInfo) => a.enabled && !a.pause && a.login !== "未登录" && a.login !== "未安装";
const whyNot = (a: AgentInfo) => (!a.enabled ? "已停用" : a.pause ? "暂停中" : a.login);

const KIND_ORDER = ["codex", "grok", "antigravity"];
const rank = (kind: string) => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : KIND_ORDER.length);
const kindsIn = (agents: AgentInfo[]) => [...new Set(agents.map((a) => a.exec))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

/**
 * “自动”那行的说明，照实写（`off` 时界面带“去打开”到设备页）：总开关关着，没点名的派活和讨论都被钩子拦下，所以是
 * “点名才找”；开着时写能用的里谁接派活（目前只有 codex）、谁接讨论。登记表还没读到时写一句通用的。
 */
export function autoHint(list: Pick<AgentList, "settings" | "agents"> | undefined | null): { text: string; off: boolean } {
  if (!list) return { text: "Claude 按「设备」页的规矩挑", off: false };
  if (!list.settings.auto) return { text: "自动指派关着：你在消息里点名才找", off: true };
  const ok = list.agents.filter(usable);
  const runs = kindsIn(ok.filter((a) => a.exec === "codex"));
  const talks = kindsIn(ok.filter((a) => a.talk));
  const parts = [runs.length ? `派活给 ${runs.map(agentName).join("、")}` : "", talks.length ? `讨论问 ${talks.map(agentName).join("、")}` : ""].filter(Boolean);
  return { text: parts.length ? `Claude 自己挑：${parts.join("，")}` : "自动指派开着，但现在没有能用的智能体", off: false };
}

/** 选单里各家一行（按种类）：只写名字，用不了的写一个原因（用户 12-15 定）。 */
export interface KindRow {
  kind: string;
  /** 这一种都用不了的原因（已停用、暂停中、未登录…）；能用是空串。 */
  reason: string;
  disabled: boolean;
  checked: boolean;
}

/** 按种类列：有一台能用就能选；都用不了的写第一台的原因、不能选。只用的那种已不在登记表也列出来（打勾），好改掉。 */
export function kindRows(agents: AgentInfo[], collab: Collab): KindRow[] {
  const chosen = collab.mode === "only" ? kindOf(collab.agent) : null;
  const rows: KindRow[] = kindsIn(agents).map((kind) => {
    const all = agents.filter((a) => a.exec === kind);
    const ok = all.some(usable);
    return { kind, reason: ok ? "" : whyNot(all[0]!), disabled: !ok, checked: kind === chosen };
  });
  if (chosen && !rows.some((r) => r.kind === chosen)) rows.push({ kind: chosen, reason: "登记表里没有了", disabled: false, checked: true });
  return rows;
}
