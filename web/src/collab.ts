/**
 * 输入框「协同」的纯逻辑（设计 D11；样子是用户 12-15 晚定的，方案 `plans/agents-collab.md`）：分三层——开关（这个对话
 * 找不找别的智能体）→ 开着时自动 / 手动 → 手动时选哪家、再可选模型（强度不选，托管定）。谁参与了不在这里，写在对话里。
 * 对话里的开关说了算：开着自动时 Claude 按分档自己派活、找人讨论；手动等于点了名，只找选的那家；关着时没点名的都被拦
 * （用户在消息里点名的照样找）。存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`）：
 * 选过的都明确存下（开着自动也存 `{"mode":"auto"}`）；没设过的跟“新对话默认开不开”（登记表 `settings.auto`，设备页改）。
 * 每条用户消息前由钩子告诉 Claude（agent-config 的 `collab-context`）。新会话页和还没开始的侧边对话还没有会话 ID：选的先
 * 记在窗口里，开会话时先存到新 ID 上再启动（`store.ts`），没动过的跟默认。12-12 的旧 exe 存过的强度照样显示。
 * 显示名用 `agentName`（codex 叫 ChatGPT），存的、发给服务器的都是种类。
 */
import { agentName, agentText, COLLAB_AUTO, type AgentInfo, type AgentList, type Collab } from "./agents.ts";

/** `<设备>/<种类>` 或种类 → 种类。 */
export const kindOf = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

/** 模型的显示名：登记表里哪台有这个模型就用它的官方名，没有写 ID。 */
function modelName(agents: AgentInfo[], id: string): string {
  for (const a of agents) {
    const m = a.models.find((x) => x.id === id);
    if (m) return m.name || m.id;
  }
  return id;
}

/** 按钮：开着自动是两个人的图标加“自动”，手动是那家的产品标志（`logo` 是种类）和名字（选了模型带上），关着是禁止图标加“已关”。 */
export function collabButton(c: Collab, agents: AgentInfo[] = []): { text: string; icon: "agents" | "ban" | null; logo: string | null } {
  if (c.mode === "only") {
    const kind = kindOf(c.agent);
    return { text: c.model ? `${agentName(kind)} · ${modelName(agents, c.model)}` : agentName(kind), icon: null, logo: kind };
  }
  return c.mode === "none" ? { text: "已关", icon: "ban", logo: null } : { text: "自动", icon: "agents", logo: null };
}

/** 旧 exe 存的模型、强度（新界面只选模型）。 */
export const legacyDetail = (c: Collab): string => (c.mode === "only" ? [c.model, c.effort].filter(Boolean).join(" · ") : "");

/** 按钮的悬停说明。 */
export function collabLabel(c: Collab): string {
  if (c.mode === "none") return "协同：关着";
  if (c.mode === "auto") return "协同：开着，自动";
  const detail = legacyDetail(c);
  return `协同：手动，只用 ${agentText(c.agent)}${detail ? `（${detail}）` : ""}`;
}

/** 没设过的对话（含草稿）跟“新对话默认开不开”；登记表没读到按开（服务器上的默认）。 */
export const defaultCollab = (list: Pick<AgentList, "settings"> | undefined | null): Collab =>
  list && !list.settings.auto ? { mode: "none" } : COLLAB_AUTO;

/** 能不能找它（「协同」手动选、@ 菜单）：启用、没暂停、登录了。 */
export const usable = (a: AgentInfo) => a.enabled && !a.pause && a.login !== "未登录" && a.login !== "未安装";
/** 用不了的一个原因（已停用、暂停中、未登录…）。 */
export const whyNot = (a: AgentInfo) => (!a.enabled ? "已停用" : a.pause ? "暂停中" : a.login);

/** 种类的先后：ChatGPT、Grok、Antigravity，别的按名字排在后面。 */
export const KIND_ORDER = ["codex", "grok", "antigravity"];
const rank = (kind: string) => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : KIND_ORDER.length);
export const kindsIn = (agents: AgentInfo[]) => [...new Set(agents.map((a) => a.exec))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

/** “自动”下面那行：能用的里谁接派活（设备上的 codex、服务器上的都接，按登记表的 `works`）、谁接讨论。这个对话开着就照开着说（和“新对话默认”无关）。 */
export function autoHint(list: Pick<AgentList, "agents"> | undefined | null): string {
  if (!list) return "Claude 自己挑派活、找谁讨论";
  const ok = list.agents.filter(usable);
  const runs = kindsIn(ok.filter((a) => a.works)).map(agentName);
  const talks = kindsIn(ok.filter((a) => a.talk)).map(agentName);
  const parts = [runs.length ? `派活给 ${runs.join("、")}` : "", talks.length ? `讨论问 ${talks.join("、")}` : ""].filter(Boolean);
  return parts.length ? `Claude 自己挑：${parts.join("，")}` : "现在没有能用的智能体，Claude 自己做";
}

/** 手动时各家一行（按种类；界面写 `agentName`）：只写名字，用不了的写一个原因（用户 12-15 定）。 */
export interface KindRow {
  kind: string;
  /** 这一种都用不了的原因（已停用、暂停中、未登录…）；能用是空串。 */
  reason: string;
  disabled: boolean;
  checked: boolean;
}

/** 按种类列：有一台能用就能选；都用不了的写第一台的原因、不能选。手动选的那种已不在登记表也列出来（打勾），好改掉。 */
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

/** 手动选的那家能选的模型。 */
export interface ModelRow {
  id: string;
  name: string;
  desc: string;
  checked: boolean;
}

/**
 * 手动选了一家后的模型：这种各台的模型合在一起（同 ID 算一个，能用的那几台在前），写了 `<设备>/<种类>` 的只看那一台；
 * `fallback` 是“托管的默认”实际是哪个（能用的第一台的默认模型；没有写“设备上的默认”）。只有一个模型时界面不出这一行。
 */
export function modelChoices(agents: AgentInfo[], collab: Collab): { rows: ModelRow[]; fallback: string } {
  if (collab.mode !== "only") return { rows: [], fallback: "" };
  const ref = collab.agent;
  const pool = agents.filter((a) => (ref.includes("/") ? a.key === ref : a.exec === ref));
  const ordered = [...pool.filter(usable), ...pool.filter((a) => !usable(a))];
  const rows: ModelRow[] = [];
  for (const a of ordered) {
    for (const m of a.models) {
      if (!rows.some((r) => r.id === m.id)) rows.push({ id: m.id, name: m.name || m.id, desc: m.desc || m.notes, checked: m.id === collab.model });
    }
  }
  const first = ordered[0];
  const fallback = first?.model ? rows.find((r) => r.id === first.model)?.name ?? first.model : "设备上的默认";
  return { rows, fallback };
}
