import type { SlashCommand } from "./model.ts";

interface CommandMenuKeyEvent {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing: boolean };
  preventDefault(): void;
  stopPropagation(): void;
}

/** 弹出的选单（`/` 命令、@ 某一家）共用的键盘规矩：↑↓ 选、回车或 Tab 选中、Esc 关。 */
interface CommandMenuActions<T> {
  select(index: number): void;
  choose(item: T): void;
  close(): void;
}

export const commandInput = (command: SlashCommand): string => `/${command.name} `;

export function handleCommandMenuKey<T>(event: CommandMenuKeyEvent, matches: T[], selected: number, actions: CommandMenuActions<T>): boolean {
  if (!matches.length) return false;
  if (event.key === "ArrowDown") actions.select((selected + 1) % matches.length);
  else if (event.key === "ArrowUp") actions.select((selected - 1 + matches.length) % matches.length);
  else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)) actions.choose(matches[selected]!);
  else if (event.key === "Escape") { event.stopPropagation(); actions.close(); }
  else return false;
  event.preventDefault();
  return true;
}
