import assert from "node:assert/strict";
import { test } from "node:test";
import { commandInput, handleCommandMenuKey } from "../src/commandMenu.ts";
import { matchCommands, type SlashCommand } from "../src/model.ts";

const commands: SlashCommand[] = [{ name: "context" }, { name: "compact", argumentHint: "<说明>" }];

for (const [index, expected] of ["/context ", "/compact "].entries()) {
  test(`有无参数提示都只填入命令：${expected.trim()}`, () => {
    let text = "/";
    let sent = 0;
    let prevented = 0;
    const pressEnter = () => {
      const event = { key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => prevented++, stopPropagation: () => {} };
      if (handleCommandMenuKey(event, matchCommands(commands, text), index, { select: assert.fail, choose: (command) => { text = commandInput(command); }, close: assert.fail })) return;
      sent++;
    };
    pressEnter();
    assert.equal(text, expected);
    assert.equal(prevented, 1);
    assert.equal(sent, 0);
    pressEnter();
    assert.equal(sent, 1);
  });
}

test("组字时回车不选命令，方向键由打开的菜单处理，Tab 填入带空格的命令", () => {
  let selected = 0;
  let filled = "";
  const actions = { select: (index: number) => { selected = index; }, choose: (command: SlashCommand) => { filled = commandInput(command); }, close: assert.fail };
  const press = (key: string, isComposing = false) => handleCommandMenuKey({
    key, shiftKey: false, nativeEvent: { isComposing }, preventDefault: () => {}, stopPropagation: () => {},
  }, commands, selected, actions);
  assert.equal(press("Enter", true), false);
  assert.equal(filled, "");
  assert.equal(press("ArrowDown"), true);
  assert.equal(selected, 1);
  assert.equal(press("ArrowUp"), true);
  assert.equal(selected, 0);
  assert.equal(press("Tab"), true);
  assert.equal(filled, "/context ");
});
