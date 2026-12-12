import type { SlashCommand } from "./model.ts";

interface CommandMenuKeyEvent {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing: boolean };
  preventDefault(): void;
  stopPropagation(): void;
}

interface CommandMenuActions {
  select(index: number): void;
  choose(command: SlashCommand): void;
  close(): void;
}

export const commandInput = (command: SlashCommand): string => `/${command.name} `;

export function handleCommandMenuKey(event: CommandMenuKeyEvent, matches: SlashCommand[], selected: number, actions: CommandMenuActions): boolean {
  if (!matches.length) return false;
  if (event.key === "ArrowDown") actions.select((selected + 1) % matches.length);
  else if (event.key === "ArrowUp") actions.select((selected - 1 + matches.length) % matches.length);
  else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)) actions.choose(matches[selected]);
  else if (event.key === "Escape") { event.stopPropagation(); actions.close(); }
  else return false;
  event.preventDefault();
  return true;
}
