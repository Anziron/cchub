import type { Thread } from "./model.ts";

export interface CollabSetting {
  enabled: boolean;
  executor: string;
  model: string;
  effort?: string;
  fast?: boolean;
}

export interface Executor {
  id: string;
  name: string;
  available: boolean;
  note: string;
  detectedAt: string;
  models: { id: string; note: string }[];
  efforts: string[];
  defaultEffort: string | null;
  fast: boolean;
  defaultFast: boolean;
}

export type OptionsState = { loading: true } | { error: string } | { executors: Executor[] };

export function parseOptions(raw: string | null): OptionsState {
  try {
    const data = JSON.parse(raw ?? "null");
    if (Array.isArray(data?.executors) && data.executors.every((e: Executor) =>
      e && [e.id, e.name, e.note, e.detectedAt].every(s => typeof s === "string")
      && [e.available, e.fast, e.defaultFast].every(b => typeof b === "boolean")
      && Array.isArray(e.efforts) && e.efforts.every(s => typeof s === "string")
      && (e.defaultEffort === null || typeof e.defaultEffort === "string")
      && Array.isArray(e.models) && e.models.every(m => m && typeof m.id === "string" && typeof m.note === "string"))) {
      return { executors: data.executors };
    }
  } catch {
    // 和字段缺失一样，由面板提示重新读取。
  }
  return { error: "协同选项的格式不对，请检查服务器上的 cc-exec" };
}

/** 强度「自动」：由 Claude 按任务难易定（规则在服务器的 CLAUDE.md），所以不出现在服务器给的 `efforts` 里。 */
export const AUTO_EFFORT = "auto";

export function executorDefaults(e: Executor): CollabSetting {
  return { enabled: true, executor: e.id, model: "auto",
    ...(e.efforts.length ? { effort: AUTO_EFFORT } : {}),
    ...(e.fast ? { fast: e.defaultFast } : {}) };
}

export function validModelName(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && !/[^A-Za-z0-9._-]/.test(name);
}

export function collabTag(setting?: CollabSetting): string {
  if (!setting?.enabled) return "<cc-collab off />";
  const { executor, model, effort, fast } = setting;
  const attrs = [`executor="${executor}"`, `model="${model}"`];
  if (effort) attrs.push(`effort="${effort}"`);
  if (fast !== undefined) attrs.push(`fast="${fast ? "on" : "off"}"`);
  return `<cc-collab ${attrs.join(" ")} />`;
}

export function collabLabel(setting?: CollabSetting): string {
  if (!setting?.enabled) return "已关闭";
  const effort = setting.effort === AUTO_EFFORT ? "强度自动" : setting.effort;
  return [setting.executor, setting.model === "auto" ? "自动" : setting.model, effort,
    setting.fast === undefined ? undefined : setting.fast ? "fast" : "标准速度"].filter(Boolean).join(" · ");
}

const suffix = /(<cc-collab (?:off|executor="([^"\r\n]+)" model="([^"\r\n]+)"(?: effort="([^"\r\n]+)")?(?: fast="(on|off)")?) \/>)\s*$/;

export function splitCollab(text: string): { text: string; tag?: string; label?: string } {
  const match = suffix.exec(text);
  if (!match) return { text };
  const [, tag, executor, model, effort, fast] = match;
  const label = collabLabel({ enabled: !!executor, executor, model, effort, fast: fast ? fast === "on" : undefined });
  return { text: text.slice(0, match.index).trimEnd(), tag, label };
}

export function lastCollabTag(thread: Thread): string | undefined {
  for (let i = thread.items.length - 1; i >= 0; i--) {
    const item = thread.items[i];
    if (item.kind !== "user" || item.state === "failed") continue;
    const tag = suffix.exec(item.text)?.[1];
    if (tag) return tag;
  }
}

export function withCollab(text: string, setting?: CollabSetting, lastTag?: string): string {
  if (text.trimStart().startsWith("/") || (!setting?.enabled && !lastTag)) return text;
  const tag = collabTag(setting);
  if (tag === lastTag) return text;
  return text ? `${text}\n\n${tag}` : tag;
}
