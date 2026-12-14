/**
 * 输入框「协同」的纯逻辑（设计 D11，托管轮 3；用户 12-12 晚定的样子）：按钮显示这个对话里参与过的智能体，
 * 面板列参与者、设限制。限制存在服务器上（`cc-agents session-set`，按 cchub 的会话 ID；状态在 `agentsStore.ts`）：
 * 自动（Claude 自己挑，不存）、只用某一个（种类或 `<设备>/<种类>`）、这个对话不找别的智能体。服务器按它挑人和把关，
 * 每条用户消息前由钩子告诉 Claude（agent-config 的 `collab-context`）。模型、强度不在这里选（要换在对话里说），
 * 12-12 的旧 exe 存过的照样显示。新会话页和还没开始的侧边对话还没有会话 ID：选的先记在窗口里，开会话时先存到新 ID 上
 * 再启动（`store.ts`）。参与者来自派活记录（`hub participants`）：Claude 跑 `cc-exec` 前后、一轮结束时重读（`execTick`）。
 */
import { deviceName, statusText, statusTone, type AgentInfo, type Collab, type Participant, type Tone } from "./agents.ts";
import { quotaMax } from "./managed.ts";
import type { Thread } from "./model.ts";

/** `<设备>/<种类>` 或种类 → 种类。 */
export const kindOf = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

/** 参与过的种类，按参与者的顺序（服务器排好了：在跑的在前，再按最近动静），两台的同一种算一个。 */
function kinds(ps: Participant[]): string[] {
  return [...new Set(ps.map((p) => p.exec || kindOf(p.agent)))];
}

/** 按钮上的字：没人参与是 null（灰色“协同”）；1 个写名字，2 个用 · 连起来，3 个以上写第一个 +N；有在跑的带圆点。 */
export function collabButton(ps: Participant[]): { text: string; running: boolean } | null {
  const names = kinds(ps);
  if (!names.length) return null;
  const text = names.length === 1 ? names[0]! : names.length === 2 ? `${names[0]} · ${names[1]}` : `${names[0]} +${names.length - 1}`;
  return { text, running: ps.some((p) => p.running) };
}

/** 参与者那一行的状态：在跑的是进行中；开始了没结束、服务器已不算在跑的（3 小时）写很久没动静；其余照派活记录。 */
export function personStatus(p: Pick<Participant, "status" | "running">): { text: string; tone: Tone; icon: string } {
  if (p.running) return { text: "进行中", tone: "busy", icon: "started" };
  if (p.status === "started") return { text: "很久没动静", tone: "muted", icon: "unknown" };
  return { text: statusText(p.status), tone: statusTone(p.status), icon: p.status };
}

/** 按钮的图标跟着限制：自动是两个人，只用某一个是图钉，不找是禁止。 */
export function collabIcon(c: Collab): "agents" | "pin" | "ban" {
  return c.mode === "only" ? "pin" : c.mode === "none" ? "ban" : "agents";
}

/** 限制写成一句话；只用某一个时带上旧 exe 存的模型、强度。 */
export function collabMode(c: Collab): string {
  if (c.mode === "none") return "这个对话不找别的智能体";
  if (c.mode === "auto") return "自动，Claude 自己挑";
  const detail = [c.model, c.effort].filter(Boolean).join(" · ");
  return `只用 ${c.agent}${detail ? `（${detail}）` : ""}`;
}

/** 按钮的悬停说明：限制 + 参与过谁。 */
export function collabLabel(c: Collab, ps: Participant[]): string {
  return `协同：${collabMode(c)}；${ps.length ? `参与过：${kinds(ps).join("、")}` : "还没有智能体参与"}`;
}

const KIND_ORDER = ["codex", "cursor", "grok", "antigravity"];
/** 接派活的种类；别的（grok、反重力）只接讨论。 */
const DISPATCH = ["codex", "cursor"];
const rank = (kind: string) => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : KIND_ORDER.length);

/** 面板“只用…”的一行（按种类）。 */
export interface KindRow {
  kind: string;
  hint: string;
  disabled: boolean;
  /** 能用的里有在线的是 true、全离线是 false；不能用、不知道是 null（不画圆点）。 */
  online: boolean | null;
  checked: boolean;
}

const usable = (a: AgentInfo) => a.enabled && !a.pause && a.login !== "未登录" && a.login !== "未安装";
const whyNot = (a: AgentInfo) => (!a.enabled ? "已停用" : a.pause ? "暂停中" : a.login);

/**
 * “只用…”按种类列：在哪几台、在线、额度（新鲜的才写）或按量计费、只接讨论；这一种都不能用的写原因、不能选。
 * 只用的那种已不在登记表也列出来（打勾），好改掉。
 */
export function kindRows(agents: AgentInfo[], collab: Collab, now: number = Date.now()): KindRow[] {
  const chosen = collab.mode === "only" ? kindOf(collab.agent) : null;
  const order = [...new Set(agents.map((a) => a.exec))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const rows: KindRow[] = order.map((kind) => {
    const all = agents.filter((a) => a.exec === kind);
    const devices = [...new Set(all.map((a) => deviceName(a.device)))].join("、");
    const ok = all.filter(usable);
    if (!ok.length) return { kind, hint: `${devices} · ${whyNot(all[0]!)}`, disabled: true, online: null, checked: kind === chosen };
    const online = ok.some((a) => a.online === true) ? true : ok.every((a) => a.online === false) ? false : null;
    // 几台都有额度时写用得最多的：任一窗口到 80% 就要审批。
    const used = ok.map((a) => quotaMax(a, now)).filter((m): m is number => m !== null);
    const quota = used.length ? `额度用了 ${Math.round(Math.max(...used))}%` : ok.some((a) => a.billing === "metered") ? "按量计费" : "";
    const hint = [devices, online === true ? "在线" : online === false ? "离线" : "", quota, DISPATCH.includes(kind) ? "" : "只接讨论"].filter(Boolean).join(" · ");
    return { kind, hint, disabled: false, online, checked: kind === chosen };
  });
  if (chosen && !rows.some((r) => r.kind === chosen)) rows.push({ kind: chosen, hint: "登记表里没有了", disabled: false, online: null, checked: true });
  return rows;
}

/** 命令里跑了 `cc-exec`（前面可以是路径、`&&`、`;`）。 */
const CC_EXEC = /(^|[\s;&|(/])cc-exec(\s|$)/;

/**
 * 什么时候重读参与者：Claude 跑 `cc-exec` 的调用开始、出结果、转后台的跑完，一轮结束（子代理里派的看不到调用，
 * 一轮结束时也能读到）。返回的字符串变了就重读。
 */
export function execTick(t: Pick<Thread, "items" | "tasks" | "stats">): string {
  let calls = 0;
  let results = 0;
  const ids = new Set<string>();
  for (const item of t.items) {
    if (item.kind !== "tool" || item.name !== "Bash") continue;
    const command = item.input.command;
    if (typeof command !== "string" || !CC_EXEC.test(command)) continue;
    calls += 1;
    ids.add(item.id);
    if (item.result !== undefined) results += 1;
  }
  const tasks = [...t.tasks.values()].filter((x) => x.toolUseId && ids.has(x.toolUseId)).map((x) => x.status).join(",");
  return `${t.stats.turns}:${calls}:${results}:${tasks}`;
}
