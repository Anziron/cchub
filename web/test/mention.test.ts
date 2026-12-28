// 输入框的 @ 某一家（12-16「协同」放开权限轮 2，设计仓库 plans/agents-open.md 第 10 条）：认出正在打的 @、列哪几家、
// 选了怎么插、发出去的消息里哪些 @ 认得出（和服务器上的钩子 collab-context 同一套）。运行：cd web && node --test test/mention.test.ts
import "./fakeStore.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentName, kindOfAlias, parseAgentList, setServerNames, type AgentInfo } from "../src/agents.ts";
import { applyMention, mentionParts, mentionQuery, mentionTargets } from "../src/mention.ts";

test("光标前在打 @：@ 在开头或前面是空白、标点才算；@ 后面是还没打完的名字；邮箱、单词中间的 @、打了空格之后都不算", () => {
  assert.deepEqual(mentionQuery("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(mentionQuery("帮我问问 @gem", 9), { start: 5, end: 9, query: "gem" });
  assert.deepEqual(mentionQuery("（@反重", 4), { start: 1, end: 4, query: "反重" });
  assert.deepEqual(mentionQuery("第一行\n@C 第二行", 6), { start: 4, end: 6, query: "C" });
  assert.equal(mentionQuery("me@example.com", 3), null);
  assert.equal(mentionQuery("请@gemini", 8), null);
  assert.equal(mentionQuery("@gemini 看看", 10), null);
  assert.equal(mentionQuery("没有 at", 5), null);
});

// 权限档、公司项目、接不接派活照服务器（cc-agents 的 tier_of、company_of、takes_work）给的样子写
const agent = (key: string, extra: object = {}) => {
  const [device, exec] = key.split("/");
  return { key, device, exec, enabled: true, login: "已登录", online: true, tier: "write", company: exec === "chatgpt", works: device === "server" || exec === "chatgpt", ...extra };
};
const agents = (...list: object[]): AgentInfo[] =>
  parseAgentList(JSON.stringify({ version: 1, settings: { auto: true }, agents: list })).value!.agents;

test("@ 菜单：每种一行（显示名），能用的在前、能选；用不了的写原因、不能选；按打的字筛名字和别名（gem、反、chat 都行）", () => {
  const list = agents(agent("server/antigravity"), agent("laptop/chatgpt", { enabled: false }), agent("desktop/chatgpt", { pause: { kind: "failures", reason: "连续失败", at: "" } }), agent("laptop/grok", { login: "未登录" }));
  assert.deepEqual(mentionTargets(list, ""), [
    { kind: "antigravity", name: "Antigravity", reason: "", disabled: false },
    { kind: "chatgpt", name: "ChatGPT", reason: "已停用", disabled: true },
    { kind: "grok", name: "Grok", reason: "未登录", disabled: true },
  ]);
  assert.deepEqual(mentionTargets(list, "gem").map((t) => t.kind), ["antigravity"]);
  assert.deepEqual(mentionTargets(list, "反").map((t) => t.kind), ["antigravity"]);
  assert.deepEqual(mentionTargets(list, "CHAT").map((t) => t.kind), ["chatgpt"]);
  assert.deepEqual(mentionTargets(list, "x"), []);
});

test("登记表还没读到：照钩子认的三种列出来、都能选（用不了的由 Claude 说明原因）", () => {
  assert.deepEqual(mentionTargets(null, "").map((t) => [t.name, t.disabled]), [["ChatGPT", false], ["Grok", false], ["Antigravity", false]]);
});

test("选了一家：打的 @ 和半截名字换成 @显示名 加一个空格（后面本来是空白就不加），光标放在空格后面", () => {
  const q = mentionQuery("帮我问问 @gem 这个方案", 9)!;
  assert.deepEqual(applyMention("帮我问问 @gem 这个方案", q, "antigravity"), { text: "帮我问问 @Antigravity 这个方案", caret: 18 });
  const start = mentionQuery("@", 1)!;
  assert.deepEqual(applyMention("@", start, "chatgpt"), { text: "@ChatGPT ", caret: 9 });
});

test("消息里认得出的 @（和钩子同一套：前面不是字母数字、点、@，后面不紧跟字母数字）拆成片段；邮箱、紧跟中文的不算", () => {
  // 认出的写成 [原文→种类]（不直接写 "@名字" 这样的字符串：仓库规则会当成 bot 键）。
  const shown = (text: string) => mentionParts(text).map((p) => (p.kind ? `[${p.text}→${p.kind}]` : p.text)).join("|");
  assert.equal(shown("@Gemini 看看这个，再问 @chatgpt。"), "[@Gemini→antigravity]| 看看这个，再问 |[@chatgpt→chatgpt]|。");
  assert.equal(shown("发给 me@grok.com"), "发给 me@grok.com");
  assert.equal(shown("@反重力帮我看看"), "@反重力帮我看看");
  assert.deepEqual(mentionParts(""), []);
});

test("服务器给了叫法就按它显示、认 @（12-17 规矩只写一处：新加一个叫法只改服务器的 lib/cc_names.py）", () => {
  setServerNames({ antigravity: { shown: "Antigravity", aliases: ["antigravity", "gemini", "反重力", "agy", "ag2"] },
    chatgpt: { shown: "ChatGPT", aliases: ["chatgpt", "codex"] }, grok: { shown: "Grok", aliases: ["grok"] } });
  try {
    assert.equal(kindOfAlias("AG2"), "antigravity");
    assert.equal(agentName("ag2"), "Antigravity");
    assert.deepEqual(mentionParts("@ag2 看看").map((p) => p.kind), ["antigravity", undefined]);
  } finally {
    setServerNames({});
  }
  assert.deepEqual(mentionParts("@ag2 看看").map((p) => p.kind), [undefined]);   // 没读到登记表时用内置的，不认 ag2
});
