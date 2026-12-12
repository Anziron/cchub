// bot 对话的纯逻辑（web/src/bots.ts）。期望值来自 bot 服务给的样本 testdata/bots/（“bot 目录约定 v1”）和手算的例子。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  botOrder,
  botView,
  cardFace,
  inputLine,
  insertLine,
  openCards,
  parseLine,
  pendingLocks,
  pendingStage,
  preview,
  unreadCount,
  type BotLine,
  type CardLine,
  type PendingInput,
} from "../src/bots.ts";

const sample = (name: string) => readFileSync(new URL(`../../testdata/bots/${name}`, import.meta.url), "utf8").trim().split("\n");
const RAW = sample("lines.jsonl");
const LINES = RAW.map((raw) => parseLine(raw)!);
const INBOX = sample("inbox.jsonl").map((raw) => JSON.parse(raw) as { line: string });
const ms = (iso: string) => Date.parse(iso);
const line = (o: object) => JSON.stringify({ v: 1, at: "2026-12-11T01:00:00Z", src: "x", ...o });

test("样本里的每一行都认得，按编号排好", () => {
  assert.equal(LINES.filter(Boolean).length, RAW.length);
  assert.deepEqual(LINES.map((l) => l.n), Array.from({ length: 28 }, (_, i) => i + 1));
  assert.deepEqual([...new Set(LINES.map((l) => l.kind))].sort(), ["card", "card_state", "notice", "reply", "report", "settings", "status", "user"]);
});

test("写了一半的行、不认识的种类和版本、缺必填键的不显示", () => {
  const half = RAW[1].slice(0, 80);
  assert.equal(parseLine(half), null);
  assert.equal(parseLine(line({ n: 1, kind: "poll", text: "以后加的种类" })), null);
  assert.equal(parseLine(line({ v: 2, n: 1, kind: "reply", text: "新版本" })), null);
  assert.equal(parseLine(line({ n: 1, kind: "card", card: "c1", title: "没有哈希", text: "", fields: [], expires: "2026-12-12T01:00:00Z", actions: [] })), null);
  assert.equal(parseLine(line({ n: 1, kind: "reply", text: "时间不对", at: "2026-12-11 01:00" })), null);
  assert.equal(parseLine("[1,2]"), null);
});

test("枚举加了新取值照样显示，用它带的文字", () => {
  const card = parseLine(line({ n: 1, kind: "card", card: "c1", title: "卡", text: "", fields: [], hash: "h", expires: "2026-12-12T01:00:00Z", actions: [["approve", "批准"]] }))! as CardLine;
  const state = parseLine(line({ n: 2, kind: "card_state", card: "c1", state: "paused", text: "暂停了" }))!;
  const { items } = botView([card, state]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind === "card" && cardFace(card, items[0].state, ms("2026-12-11T02:00:00Z")).label, "暂停了");
});

test("卡片显示全部字段：一项不少、顺序不变（你批准的就是你看到的）", () => {
  const card = LINES[2] as CardLine;
  const { items } = botView(LINES);
  const shown = items.find((item) => item.kind === "card" && item.line.n === 3);
  assert.ok(shown && shown.kind === "card");
  assert.deepEqual(shown.line.fields, [
    ["种类", "例行任务"],
    ["例行任务", "dig"],
    ["标题", "深挖 owner/repo"],
    ["说明", "分数 8，值得派人读一遍代码。"],
    ["输入", "{\"url\": \"https://github.com/owner/repo\"}"],
  ]);
  assert.equal(shown.line.hash, card.hash);
});

test("卡片状态折进它前面最近一张同编号的卡片；重提的卡片有自己的状态", () => {
  const { items } = botView(LINES);
  const cards = items.filter((item) => item.kind === "card");
  assert.deepEqual(cards.map((c) => c.kind === "card" && [c.line.n, c.state?.state ?? null]), [
    [3, "expired"],
    [5, "done"],
    [17, "done"],
    [20, "superseded"],
    [21, "denied"],
  ]);
  assert.ok(!items.some((item) => (item as { line: BotLine }).line.kind === "card_state"), "状态行不单独画");
});

test("进度折进那句话里；静音开关只在变了的时候显示", () => {
  const { items, muted, hint, links } = botView(LINES);
  const ask = items.find((item) => item.kind === "user" && item.line.n === 13);
  assert.ok(ask && ask.kind === "user");
  assert.equal(ask.status?.state, "done");
  assert.ok(!items.some((item) => item.kind === "status"));
  assert.deepEqual(items.filter((item) => item.kind === "settings").map((item) => item.line.n), [28]);
  assert.equal(muted, true);
  assert.equal(hint, "可以说：第 3 条没用、记住……、帮我查一下……");
  assert.deepEqual(links, [["运行记录", "https://bots.example.com/"]]);
});

test("seen 是画出来的最后一行；卡片被整理掉的状态行、不认识的行不算", () => {
  assert.equal(botView(LINES).seen, 28);
  const reply = parseLine(line({ n: 40, kind: "reply", text: "好" }))!;
  const orphan = parseLine(line({ n: 41, kind: "card_state", card: "gone", state: "done" }))!;
  assert.equal(botView([...LINES, reply, orphan]).seen, 40);
});

test("到期前能点、剩多久；到了到期时间不等过期那一行就变灰", () => {
  const card = LINES[19] as CardLine; // e19a77，到 12-16 01:00
  const before = cardFace(card, undefined, ms("2026-12-15T21:30:00Z"));
  assert.deepEqual([before.label, before.tone, before.actions.map(([a]) => a), before.remaining], ["等你批准", "open", ["approve", "deny"], "还剩 3 小时"]);
  const after = cardFace(card, undefined, ms("2026-12-16T01:00:00Z"));
  assert.deepEqual([after.label, after.expired, after.actions], ["已过期", true, []]);
});

test("失败的卡片没到期可以重新批准，到期了就不能了；办完的没有按钮", () => {
  const card = LINES[4] as CardLine; // 重提的 3f9a2c，到 12-14 01:00
  const failed = LINES[9];
  assert.equal(failed.kind, "card_state");
  if (failed.kind !== "card_state") return;
  const early = cardFace(card, failed, ms("2026-12-13T03:00:00Z"));
  assert.deepEqual([early.label, early.tone, early.actions], ["失败，可重新批准", "failed", [["approve", "重新批准"]]]);
  assert.deepEqual(cardFace(card, failed, ms("2026-12-14T01:00:14Z")).actions, []);
  const done = LINES[11];
  if (done.kind !== "card_state") return;
  assert.deepEqual(cardFace(card, done, ms("2026-12-13T03:30:00Z")).actions, []);
});

test("等你批准的卡片：后面没有状态行、还没到期", () => {
  assert.deepEqual(openCards(LINES, ms("2026-12-15T01:10:00Z")).map((c) => c.card), []);
  const head = LINES.slice(0, 20); // 到 e19a77 刚发出来
  assert.deepEqual(openCards(head, ms("2026-12-15T01:10:00Z")).map((c) => c.card), ["e19a77"]);
  assert.deepEqual(openCards(head, ms("2026-12-16T01:00:00Z")), []);
  assert.deepEqual(openCards(LINES.slice(0, 3), ms("2026-12-11T02:00:00Z")).map((c) => c.n), [3]);
});

test("未读只数 bot 发来的消息：日报、卡片、回话、提醒", () => {
  assert.equal(unreadCount(LINES, 28), 0);
  // n 23～28：user、card_state、reply、notice、reply、settings
  assert.equal(unreadCount(LINES, 22), 3);
  assert.equal(unreadCount(LINES, 0), 11);
});

test("列表的预览是最后一条消息", () => {
  const now = ms("2026-12-16T10:00:00Z");
  assert.deepEqual(preview(LINES, now), { text: "这周的花费 0.31 美元，还剩 0.69。", at: ms("2026-12-16T09:00:00Z") });
  assert.equal(preview(LINES.slice(0, 3), ms("2026-12-11T02:00:00Z"))?.text, "等你批准：深挖 owner/repo");
  assert.equal(preview(LINES.slice(0, 4), ms("2026-12-12T02:00:00Z"))?.text, "深挖 owner/repo：过期");
  assert.equal(preview(LINES.slice(0, 6), now)?.text, "你：要");
  assert.equal(preview(LINES.slice(0, 1), now), null);
});

test("列表顺序：最近有消息的在前，系统对话排最后", () => {
  const chat = (key: string, at: string | null) => ({
    key,
    title: key,
    updated: null,
    lines: at ? [parseLine(line({ n: 1, kind: "reply", text: "x", at }))!] : [],
  });
  const order = botOrder([chat("@_system", "2026-12-16T00:00:00Z"), chat("@demo-a", "2026-12-14T00:00:00Z"), chat("@demo-b", "2026-12-15T00:00:00Z"), chat("@demo-c", null)]);
  assert.deepEqual(order.map((c) => c.key), ["@demo-b", "@demo-a", "@demo-c", "@_system"]);
});

test("重复的行（缓存回放、从头重订）按编号去掉，乱序到的插回原位", () => {
  const lines: BotLine[] = [];
  for (const l of [LINES[0], LINES[2], LINES[1], LINES[2], LINES[0]]) insertLine(lines, l);
  assert.deepEqual(lines.map((l) => l.n), [1, 2, 3]);
});

test("按钮发出的输入和收件样本一字不差", () => {
  const card = LINES[4] as CardLine;
  assert.equal(inputLine({ kind: "card", action: "approve", card: card.card, hash: card.hash, label: "批准" }, 5), INBOX[1].line);
  const deny = LINES[20] as CardLine;
  assert.equal(inputLine({ kind: "card", action: "deny", card: deny.card, hash: deny.hash, label: "拒绝" }, 22), INBOX[2].line);
  assert.equal(inputLine({ kind: "item", action: "useless", n: 2, no: 2, label: "没用" }, 25), INBOX[3].line);
  assert.equal(inputLine({ kind: "settings", muted: true }, 27), INBOX[4].line);
});

test("日报条目的编号从 1 数，按 result.items 里的位置，不跳过认不出的", () => {
  const report = parseLine(line({ n: 1, kind: "report", routine: "daily", run: "r1", title: "日报", result: { items: [{ title: "一" }, { text: "没有标题" }, { title: "三", folded: true }] } }))!;
  assert.equal(report.kind, "report");
  if (report.kind !== "report") return;
  assert.deepEqual(report.result.items.map((item) => [item.no, item.title, item.folded]), [[1, "一", false], [3, "三", true]]);
});

// ---- 你点的按钮走到哪了 ----

const approve: PendingInput = { id: "0b6c9a5e-1f0e-4d3a-9c2b-7d4e5f6a7b8c", action: { kind: "card", action: "approve", card: "3f9a2c", hash: "h", label: "批准" }, sentAt: 0 };
const T0 = ms("2026-12-13T02:09:59Z");

test("点了之后：发送中 → 已送达 → 回显了等办完 → 卡片状态到了算办完", () => {
  assert.equal(pendingStage(approve, LINES.slice(0, 5), true, T0), "sending");
  const acked = { ...approve, ackAt: T0 };
  assert.equal(pendingStage(acked, LINES.slice(0, 5), true, T0 + 1000), "delivered");
  assert.equal(pendingStage(acked, LINES.slice(0, 6), true, T0 + 2000), "echoed");
  assert.equal(pendingStage(acked, LINES.slice(0, 7), true, T0 + 2000), "done");
  assert.ok(pendingLocks("sending") && pendingLocks("delivered") && pendingLocks("echoed"));
});

test("回话也算办完（没办成时 bot 回一句原因）；只认这次输入的回话", () => {
  const acked = { ...approve, ackAt: T0 };
  const echo = LINES[5];
  const other = parseLine(line({ n: 7, kind: "reply", text: "别的", for: "someone-else" }))!;
  const mine = parseLine(line({ n: 8, kind: "reply", text: "已经拒绝过了，不能再批准", for: approve.id }))!;
  assert.equal(pendingStage(acked, [echo, other], true, T0 + 2000), "echoed");
  assert.equal(pendingStage(acked, [echo, other, mine], true, T0 + 2000), "done");
});

test("bot 服务没在运行：一直等它恢复；在运行但 30 秒没回显：可以再点", () => {
  const acked = { ...approve, ackAt: T0 };
  assert.equal(pendingStage(acked, [], false, T0 + 600_000), "waiting");
  assert.ok(pendingLocks("waiting"));
  assert.equal(pendingStage(acked, [], true, T0 + 29_000), "delivered");
  assert.equal(pendingStage(acked, [], true, T0 + 30_000), "stuck");
  assert.ok(!pendingLocks("stuck"));
});

test("没送到的可以再点", () => {
  assert.equal(pendingStage({ ...approve, error: "连接断了，没发出去" }, [], true, T0), "failed");
  assert.ok(!pendingLocks("failed"));
});
