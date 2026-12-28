/**
 * 输入框「协同」的纯逻辑（设计 D11；样子是用户 12-15 晚定的，方案 `plans/agents-collab.md`；12-22 减了说明、手动改成按台列，
 * `plans/side-tidy.md`）：分三层——开关（这个对话找不找别的智能体）→ 开着时自动 / 手动 → 手动时选哪一台上的哪家、再可选
 * 模型。没选模型就是 Claude 每次按任务自己选（不是官方默认），强度也由它选。谁参与了不在这里，写在对话里。
 * 对话里的开关说了算：开着自动时 Claude 按分档自己派活、找人讨论；手动等于点了名，只找选的那家；关着时没点名的都被拦
 * （用户在消息里点名的照样找）。存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`）：
 * 选过的都明确存下（开着自动也存 `{"mode":"auto"}`）；没设过的跟“新对话默认开不开”（登记表 `settings.auto`，设备页改）。
 * 每条用户消息前由钩子告诉 Claude（agent-config 的 `collab-context`）。新会话页和还没开始的侧边对话还没有会话 ID：选的先
 * 记在窗口里，开会话时先存到新 ID 上再启动（`store.ts`），没动过的跟默认。
 * 显示名用 `agentName`，存的、发给服务器的都是种类。
 */
import { agentBrand, agentName, agentText, COLLAB_AUTO, deviceName, type AgentInfo, type AgentList, type Collab } from "./agents.ts";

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

/** 按钮的悬停说明。 */
export function collabLabel(c: Collab): string {
  if (c.mode === "none") return "协同：关着";
  if (c.mode === "auto") return "协同：开着，自动";
  const detail = [c.model, c.effort].filter(Boolean).join(" · ");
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
export const KIND_ORDER = ["chatgpt", "grok", "antigravity"];
export const isKnown = (kind: string) => KIND_ORDER.includes(agentBrand(kind) ?? kind);
const rank = (kind: string) => (isKnown(kind) ? KIND_ORDER.indexOf(agentBrand(kind) ?? kind) : KIND_ORDER.length);
export const kindsIn = (agents: AgentInfo[]) => [...new Set(agents.map((a) => a.exec))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

/** 开着自动、却一个能用的都没有：选单里说一声，不然不知道为什么没人干活。登记表没读到不算。 */
export const nobodyUsable = (list: Pick<AgentList, "agents"> | undefined | null): boolean => !!list && !list.agents.some(usable);

/** 手动时每一台一行。 */
export interface AgentRow {
  /** `<设备>/<种类>`，选了就存它。 */
  key: string;
  kind: string;
  /** 右边小字：在哪台设备上；用不了的接着写原因，离线、只能讨论的也写。 */
  where: string;
  disabled: boolean;
  checked: boolean;
}

/** 一个种类里的先后，和服务器挑人（`cc-agents pick`）一样：服务器上的在前，再是项目那台设备（`device`）上的，再是别的。 */
const place = (a: AgentInfo, device: string) => (a.device === "server" ? 0 : a.device === device ? 1 : 2);
const inOrder = (agents: AgentInfo[], device: string) => kindsIn(agents).flatMap((kind) =>
  agents.filter((a) => a.exec === kind).sort((a, b) => place(a, device) - place(b, device) || a.device.localeCompare(b.device)));

/** 手动选的是哪一台：旧版只存了种类的，照服务器会挑的那台（能用的第一台）。 */
function chosen(agents: AgentInfo[], collab: Collab, device: string): AgentInfo | undefined {
  if (collab.mode !== "only") return undefined;
  const ref = collab.agent;
  if (ref.includes("/")) return agents.find((a) => a.key === ref);
  const same = inOrder(agents, device).filter((a) => a.exec === ref);
  return same.find(usable) ?? same[0];
}

/** 手动时列的各台。设备上的只能做那台设备上的项目，别的项目找它只能讨论。选中的那台不在登记表里了也列出来，好改掉。 */
export function agentRows(agents: AgentInfo[], collab: Collab, device: string): AgentRow[] {
  const picked = chosen(agents, collab, device);
  const rows = inOrder(agents, device).map((a): AgentRow => {
    const ok = usable(a);
    const works = a.works && (!device || a.device === "server" || a.device === device);
    const note = !ok ? whyNot(a) : a.online === false ? "离线" : works ? "" : "只讨论";
    return { key: a.key, kind: a.exec, where: [deviceName(a.device), note].filter(Boolean).join(" · "), disabled: !ok, checked: a === picked };
  });
  if (collab.mode === "only" && !picked) rows.push({ key: collab.agent, kind: kindOf(collab.agent), where: "登记表里没有了", disabled: false, checked: true });
  return rows;
}

/** 手动选的那台能选的模型。 */
export interface ModelRow {
  id: string;
  name: string;
  desc: string;
  checked: boolean;
}

/** 手动选了一台后能选的模型；一个都不选就是 Claude 自己选。只有一个模型时界面不出“模型”这一行。 */
export const modelChoices = (agents: AgentInfo[], collab: Collab, device: string): ModelRow[] =>
  chosen(agents, collab, device)?.models.map((m) => ({ id: m.id, name: m.name || m.id, desc: m.desc || m.notes, checked: collab.mode === "only" && m.id === collab.model })) ?? [];
