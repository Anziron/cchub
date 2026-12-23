// 侧边栏的分组、排序和相对时间：纯函数，不依赖 React。时间戳都是秒。
import type { Approval } from "./agents.ts";
import { pendingText } from "./groupChat.ts";
import { firstAsk, needsYou, type Ask, type Thread } from "./model.ts";
import type { Session } from "./store.ts";

/**
 * 侧栏的“等你”：Claude 的卡片没回答、Claude 发了提醒（`needsYou`），或这个对话里服务器上的智能体有等你批准的请示
 * （没过期的；12-17 用户要和 Claude 的一样在侧栏写着要你干什么）。会话行、状态图标、过滤菜单、新会话页的计数都看它
 * （经 `store.waits`）。
 */
export function waitsFor(thread: Thread, approvals: readonly Approval[], now: number = Date.now()): boolean {
  return needsYou(thread) || pendingText(approvals, now) !== null;
}

export function askHint(ask?: Ask): string {
  if (ask?.kind === "plan") return "方案等你确认";
  if (ask?.kind === "question") return "有个问题要问你";
  return ask?.toolName === "Bash" ? "要运行一条命令" : "要你批准一个操作";
}

/**
 * 侧栏“等你”的会话多出的那行提示：先说 Claude 没回答的卡片（这一轮卡在它上面），再说别家等你批准的请示
 * （`request` 是 `pendingText` 的那句“等你批准：谁要做什么”），最后是 Claude 提醒的原话。
 */
export function waitHint(thread: Thread, request: string | null = null): string {
  const ask = firstAsk(thread);
  if (ask) return askHint(ask);
  if (request) return request;
  return thread.reminder === undefined ? askHint() : `提醒你：${thread.reminder}`;
}

/**
 * 主对话这一行替谁说话：主对话自己不等你、有侧边对话在等你时说那个。所有没关的侧边对话都看，不只看窗格里正显示的
 * （12-22 起可以同时开着几个）。`waits` 缺省只看 Claude 的卡片和提醒。
 */
export function sidebarStatusSource(main: Session, sides: readonly Session[], waits: (s: Session) => boolean = (s) => needsYou(s.thread)) {
  const side = waits(main) ? undefined : sides.find((s) => !s.archived && waits(s));
  return side ? { session: side, prefix: "侧边：" } : { session: main, prefix: "" };
}

export const SERVER_GROUP = "服务器";
/** 浏览服务器本机目录时发给 hubd 的设备名（同 `server/src/workspace.rs` 的 `SERVER_DEVICE`）。 */
export const SERVER_DEVICE = "@server";

// 与 store.ts 的 describeCwd 同规则；store 依赖浏览器环境，纯函数测试里不能 import。
function describeCwd(cwd: string): { project: string; device: string } {
  const parts = cwd.split("/").filter(Boolean);
  return { project: parts[parts.length - 1] ?? "/", device: parts[0] === "mnt" && parts[1] ? parts[1] : SERVER_GROUP };
}

export interface RowSession {
  id: string;
  cwd?: string;
  updated: number;
  /** 最后一次用户发言时间；排序用，没有时退回 `updated`。 */
  active?: number | null;
}

export interface ProjectGroupData<T extends RowSession> {
  /** 分组键：完整 cwd，没有 cwd 时为空串。 */
  key: string;
  project: string;
  /** 只在同名项目冲突时有值。 */
  device: string;
  sessions: T[];
}

/** 排序键：只随用户发言变化，模型输出不影响顺序。 */
export const sortKey = (s: Pick<RowSession, "active" | "updated">) => s.active ?? s.updated;

const byTime = (a: RowSession, b: RowSession) => sortKey(b) - sortKey(a);

/** 按完整 cwd 分组；组按组内最新会话倒序，组内按时间倒序。 */
export function groupProjects<T extends RowSession>(sessions: T[]): ProjectGroupData<T>[] {
  const map = new Map<string, T[]>();
  for (const session of [...sessions].sort(byTime)) {
    const key = session.cwd ?? "";
    map.set(key, [...(map.get(key) ?? []), session]);
  }
  const groups = [...map].map(([key, list]) => ({ key, project: key ? describeCwd(key).project : SERVER_GROUP, device: "", sessions: list }));
  const count = new Map<string, number>();
  for (const g of groups) count.set(g.project, (count.get(g.project) ?? 0) + 1);
  for (const g of groups) if (g.key && (count.get(g.project) ?? 0) > 1) g.device = describeCwd(g.key).device;
  return groups.sort((a, b) => byTime(a.sessions[0]!, b.sessions[0]!));
}

/**
 * 设备颜色：蓝、绿、琥珀、玫瑰、灰，两两一眼能分开（用户认为青绿和草绿、天蓝和灰蓝是同一种，也不要紫色这类重颜色）。
 * 每项是 [色相, 饱和度%]，界面按主题取明度（CSS 的 light-dark）。
 */
export const DEVICE_COLORS: [number, number][] = [[212, 45], [140, 38], [38, 55], [348, 42], [0, 0]];

/** 每台设备的颜色编号：按名字排序依次分配，前五台一定不撞色，之后从头轮。 */
export function assignDeviceColors(names: string[]): Map<string, number> {
  const sorted = [...new Set(names)].sort((a, b) => a.localeCompare(b));
  return new Map(sorted.map((name, i) => [name, i % DEVICE_COLORS.length]));
}

/** 会话所在的设备；服务器本地目录和没有 cwd 的归 `SERVER_GROUP`。 */
export const deviceOf = (cwd?: string) => (cwd ? describeCwd(cwd).device : SERVER_GROUP);

export interface DeviceGroupData<T extends RowSession> {
  /** 设备名；服务器本地目录和没有 cwd 的会话归 `SERVER_GROUP`。 */
  device: string;
  /** 段内的项目组。`device` 字段在这里用来区分同一设备上的同名项目（放上级目录），没冲突时为空。 */
  projects: ProjectGroupData<T>[];
}

/** 按设备分段，段内按项目分组（规则同 groupProjects）；段按段内最新会话倒序。 */
export function groupDevices<T extends RowSession>(sessions: T[]): DeviceGroupData<T>[] {
  const map = new Map<string, T[]>();
  for (const s of sessions) {
    const device = deviceOf(s.cwd);
    map.set(device, [...(map.get(device) ?? []), s]);
  }
  const sections = [...map].map(([device, list]) => {
    const projects = groupProjects(list);
    const count = new Map<string, number>();
    for (const g of projects) count.set(g.project, (count.get(g.project) ?? 0) + 1);
    for (const g of projects) g.device = g.key && (count.get(g.project) ?? 0) > 1 ? parentDir(g.key) : "";
    return { device, projects };
  });
  return sections.sort((a, b) => byTime(a.projects[0]!.sessions[0]!, b.projects[0]!.sessions[0]!));
}

/** 项目的上级目录（去掉 `/mnt/<设备>`），区分同一设备上的同名项目。 */
export function parentDir(cwd: string): string {
  const parts = cwd.split("/").filter(Boolean);
  const start = parts[0] === "mnt" ? 2 : 0;
  return parts.slice(start, -1).join("/") || "/";
}

/** 所有会话按时间倒序，最多 limit 条，附项目名。 */
export function recentSessions<T extends RowSession>(sessions: T[], limit = 10): { session: T; project: string }[] {
  return [...sessions].sort(byTime).slice(0, limit).map((session) => ({ session, project: session.cwd ? describeCwd(session.cwd).project : SERVER_GROUP }));
}

/**
 * 自定义的项目顺序（侧栏里拖动项目标题排出来的）：在 `order` 里的按它排；不在的是之后新出现的项目，
 * 排在最前面、彼此按时间。`order` 为空时原样返回（按最近使用排序）。
 */
export function orderProjects<T extends RowSession>(projects: ProjectGroupData<T>[], order: readonly string[]): ProjectGroupData<T>[] {
  if (!order.length) return projects;
  const rank = new Map(order.map((key, i) => [key, i]));
  const fresh = projects.filter((g) => !rank.has(g.key));
  const known = projects.filter((g) => rank.has(g.key)).sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  return [...fresh, ...known];
}

/** 把 `key` 挪到 `index` 处（`index` 是挪动前列表里的插入位置，0～长度）。 */
export function moveKey(keys: readonly string[], key: string, index: number): string[] {
  const from = keys.indexOf(key);
  if (from < 0) return [...keys];
  const rest = keys.filter((k) => k !== key);
  rest.splice(index > from ? index - 1 : index, 0, key);
  return rest;
}

/** 一台设备拖完后的完整顺序写回总顺序（各台设备的项目互不比较，所以直接放到最后）。 */
export function saveOrder(order: readonly string[], keys: readonly string[]): string[] {
  const set = new Set(keys);
  return [...order.filter((k) => !set.has(k)), ...keys];
}

/**
 * 一台设备的「最近对话」：段内所有项目的会话按时间倒序，最多 limit 条（侧栏放在这台设备的项目列表下面）。
 * 只有一个项目时和那个项目组重复，返回空。
 */
export function deviceRecent<T extends RowSession>(section: DeviceGroupData<T>, limit: number): T[] {
  if (section.projects.length < 2) return [];
  return recentSessions(section.projects.flatMap((g) => g.sessions), limit).map((r) => r.session);
}

/** 相对时间：刚刚 / N 分钟 / N 小时 / 昨天 / N 天。 */
export function formatAgo(updated: number, now: number): string {
  const sec = Math.max(0, now - updated);
  if (sec < 60) return "刚刚";
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时`;
  if (sec < 172800) return "昨天";
  return `${Math.floor(sec / 86400)} 天`;
}

export interface DateGroupData<T extends RowSession> {
  key: string;
  label: string;
  sessions: T[];
}

/** 按最后发言时间分组：今天 / 昨天 / 7 天内 / 更早（按本地日期算）。空组不返回。 */
export function groupByDate<T extends RowSession>(sessions: T[], now: number): DateGroupData<T>[] {
  const today = new Date(now * 1000);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime() / 1000;
  const groups: DateGroupData<T>[] = [
    { key: "#today", label: "今天", sessions: [] },
    { key: "#yesterday", label: "昨天", sessions: [] },
    { key: "#week", label: "7 天内", sessions: [] },
    { key: "#older", label: "更早", sessions: [] },
  ];
  for (const session of [...sessions].sort(byTime)) {
    const t = sortKey(session);
    const index = t >= start ? 0 : t >= start - 86400 ? 1 : t >= start - 6 * 86400 ? 2 : 3;
    groups[index].sessions.push(session);
  }
  return groups.filter((g) => g.sessions.length);
}

/** `warn`：Tailscale 在线，但有项目目录读不到（挂载断了）。 */
export type DeviceState = "online" | "offline" | "warn" | "unknown";

export const DEVICE_STATE: Record<DeviceState, string> = {
  online: "在线",
  offline: "离线",
  warn: "目录读不到",
  unknown: "未检测",
};

export interface DeviceProject {
  cwd: string;
  project: string;
  sessions: number;
  running: number;
}

export interface DeviceEntry {
  name: string;
  os: string | null;
  state: DeviceState;
  projects: DeviceProject[];
}

/**
 * 侧栏底部的设备：登记的设备全部列出，在线状态以 hubd 的登记表（Tailscale）为准；
 * 已订阅会话的挂载探测用来发现“设备在线但目录读不到”。还没拿到登记表时只按探测，没订阅的是“未检测”。
 * 在线的排前面，其余按名字。
 */
export function deviceList(
  registry: { name: string; os: string | null; online: boolean }[] | null,
  sessions: { cwd?: string; attached: boolean; deviceOnline: boolean; running: boolean }[],
): DeviceEntry[] {
  const probes = new Map<string, DeviceState>();
  const projects = new Map<string, Map<string, DeviceProject>>();
  for (const s of sessions) {
    const parts = (s.cwd ?? "").split("/").filter(Boolean);
    if (parts[0] !== "mnt" || !parts[1] || !s.cwd) continue;
    const device = parts[1];
    const prev = probes.get(device) ?? "unknown";
    const next: DeviceState = !s.attached ? "unknown" : s.deviceOnline ? "online" : "offline";
    // 有一个目录读不到就记下来；登记表说在线时据此提示挂载有问题。
    probes.set(device, prev === "offline" || next === "unknown" ? prev : next);
    const list = projects.get(device) ?? new Map<string, DeviceProject>();
    const p = list.get(s.cwd) ?? { cwd: s.cwd, project: parts[parts.length - 1], sessions: 0, running: 0 };
    p.sessions++;
    if (s.running) p.running++;
    list.set(s.cwd, p);
    projects.set(device, list);
  }
  const names = new Set([...(registry ?? []).map((d) => d.name), ...probes.keys()]);
  const entries = [...names].map((name): DeviceEntry => {
    const reg = registry?.find((d) => d.name === name);
    const probe = probes.get(name) ?? "unknown";
    let state: DeviceState;
    if (!reg) state = registry ? probe : probe === "offline" && hasOnlineProbe(sessions, name) ? "online" : probe;
    else state = !reg.online ? "offline" : probe === "offline" ? "warn" : "online";
    const list = [...(projects.get(name)?.values() ?? [])].sort((a, b) => a.cwd.localeCompare(b.cwd));
    return { name, os: reg?.os ?? null, state, projects: list };
  });
  const rank = (s: DeviceState) => (s === "online" || s === "warn" ? 0 : 1);
  return entries.sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name));
}

/** 没有登记表时沿用旧规则：同一设备有一个目录探测在线就算在线。 */
const hasOnlineProbe = (sessions: { cwd?: string; attached: boolean; deviceOnline: boolean }[], device: string) =>
  sessions.some((s) => s.attached && s.deviceOnline && s.cwd?.startsWith(`/mnt/${device}/`));
