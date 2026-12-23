/**
 * 新会话页选在哪儿干活（用户 12-22：设备是设备、项目是项目，先选设备再选项目）：用过的项目按设备分开，最近用过的在前。
 * 用过的目录另记在本机：会话目录 7 天没动静会被服务器清理，项目不该跟着从列表里消失。
 */
import { deviceOf, parentDir, sortKey, type RowSession } from "./sidebar.ts";

/** 目录 → 最后一次用它的时间（秒），最近用过的在前。 */
export type Workspaces = Record<string, number>;

const KEEP_SECONDS = 60 * 86_400;
const MAX = 60;

/** 并上会话列表里的目录；60 天没用过的丢掉。`/tmp` 下的是测试留下的，不记。 */
export function mergeWorkspaces(old: Workspaces, sessions: Iterable<Omit<RowSession, "id">>, now: number): Workspaces {
  const all = new Map(Object.entries(old));
  for (const s of sessions) if (s.cwd && !s.cwd.startsWith("/tmp/")) all.set(s.cwd, Math.max(all.get(s.cwd) ?? 0, sortKey(s)));
  return Object.fromEntries([...all].filter(([, at]) => now - at < KEEP_SECONDS).sort((a, b) => b[1] - a[1]).slice(0, MAX));
}

export interface ProjectChoice {
  cwd: string;
  project: string;
  /** 这台上有几个同名的项目时写上级目录；不重名是空串。 */
  hint: string;
}

/** 一台设备（服务器自己是“服务器”）上用过的项目，先后照 `cwds`。 */
export function projectsOn(cwds: readonly string[], device: string): ProjectChoice[] {
  const here = cwds.filter((cwd) => deviceOf(cwd) === device).map((cwd) => ({ cwd, project: cwd.split("/").filter(Boolean).pop() ?? "/" }));
  return here.map((p) => ({ ...p, hint: here.some((o) => o !== p && o.project === p.project) ? parentDir(p.cwd) : "" }));
}
