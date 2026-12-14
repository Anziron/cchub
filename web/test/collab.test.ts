// 输入框「协同」：按钮显示这个对话里参与过的智能体，面板列参与者、设限制（自动 / 只用某一个 / 不找，存在服务器上，见 collab.ts 开头）。
import { fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { collabButton, collabIcon, collabLabel, execTick, kindRows, personStatus } from "../src/collab.ts";
import type { AgentInfo, Collab, Participant } from "../src/agents.ts";
import type { Item, Task, Thread } from "../src/model.ts";
import { NEW_DRAFT } from "../src/nav.ts";
import { Store } from "../src/store.ts";

// 新会话几秒后刷新列表拿标题（setTimeout）：换成假时钟，测试不用等。settle 用的 setImmediate 不受影响。
beforeEach(() => {
  storage.clear();
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => mock.timers.reset());

const NOW = new Date(2026, 11, 14, 16, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const agent = (key: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  key, device: key.split("/")[0]!, exec: key.split("/")[1]!, enabled: true, model: "", effort: "", efforts: ["low", "medium", "high", "xhigh"],
  models: [], notes: "", scratch: "", online: true, login: "已登录", stats: { total: 0, done: 0, failed: 0, review_pass: 0, review_fail: 0 },
  locked: [], version: "", billing: "subscription", pause: null, observed: null, talk: true, ...extra,
});
const withQuota = (used: number[], checkedAgo = 10): Partial<AgentInfo> => ({
  observed: {
    installed: true, version: "", login: "account", plan: "", provider: "", device_model: "", device_effort: "", install: "", quota_error: "", relay_error: "", error: "", probed_at: ago(5), models_at: "",
    quota: { allowed: null, plan: "", checked_at: ago(checkedAgo), windows: used.map((u, i) => ({ name: `窗口${i}`, used: u, minutes: 300, resets_at: null })) },
  },
});
const person = (agentKey: string, extra: Partial<Participant> = {}): Participant => ({
  agent: agentKey, exec: agentKey.split("/")[1]!, device: agentKey.split("/")[0]!, status: "done", running: false, task: "查一下", task_type: "讨论", talk: "", at: ago(3), updated: ago(2), count: 1, ...extra,
});
const AUTO: Collab = { mode: "auto" };
const only = (agentRef: string, model = "", effort = ""): Collab => ({ mode: "only", agent: agentRef, model, effort });

test("按钮上的字：没人参与是 null（灰色“协同”）；1 个写名字，2 个用 · 连起来，3 个以上写第一个 +N；按种类去重；有在跑的带圆点", () => {
  assert.equal(collabButton([]), null);
  assert.deepEqual(collabButton([person("laptop/codex")]), { text: "codex", running: false });
  assert.deepEqual(collabButton([person("laptop/codex", { running: true }), person("laptop/cursor")]), { text: "codex · cursor", running: true });
  assert.deepEqual(collabButton([person("laptop/codex"), person("laptop/grok"), person("server/antigravity")]), { text: "codex +2", running: false });
  assert.deepEqual(collabButton([person("laptop/codex"), person("desktop/codex"), person("laptop/grok")]), { text: "codex · grok", running: false }, "两台的 codex 算一个");
});

test("图标和悬停说明跟着限制：自动、只用某一个（旧 exe 存的模型、强度也写上）、不找；带上参与过谁", () => {
  assert.deepEqual([collabIcon(AUTO), collabIcon(only("codex")), collabIcon({ mode: "none" })], ["agents", "pin", "ban"]);
  assert.equal(collabLabel(AUTO, []), "协同：自动，Claude 自己挑；还没有智能体参与");
  assert.equal(collabLabel(only("codex", "gpt-6.1-sol", "high"), [person("laptop/codex")]), "协同：只用 codex（gpt-6.1-sol · high）；参与过：codex");
  assert.equal(collabLabel({ mode: "none" }, [person("laptop/codex"), person("server/antigravity")]), "协同：这个对话不找别的智能体；参与过：codex、antigravity");
});

test("“只用…”按种类列：在哪几台、在线、额度或按量计费、只接讨论；都不能用的写原因、不能选；选中的那种打勾", () => {
  const agents = [
    agent("laptop/codex", withQuota([25.4, 10])), agent("desktop/codex", { online: false }),
    agent("laptop/cursor", { talk: false, pause: { kind: "exec", reason: "中枢暂停", at: ago(60), until: null } }),
    agent("laptop/grok", { enabled: false }), agent("server/antigravity"), agent("desktop/codex2", { exec: "codex", key: "desktop/codex2", billing: "metered", online: false }),
  ];
  assert.deepEqual(kindRows(agents, AUTO, NOW), [
    { kind: "codex", hint: "laptop、desktop · 在线 · 额度用了 25%", disabled: false, online: true, checked: false },
    { kind: "cursor", hint: "laptop · 暂停中", disabled: true, online: null, checked: false },
    { kind: "grok", hint: "laptop · 已停用", disabled: true, online: null, checked: false },
    { kind: "antigravity", hint: "服务器 · 在线 · 只接讨论", disabled: false, online: true, checked: false },
  ]);
  assert.equal(kindRows([agent("desktop/codex", { billing: "metered", online: false })], AUTO, NOW)[0]!.hint, "desktop · 离线 · 按量计费");
  assert.equal(kindRows([agent("laptop/codex", { login: "未登录" })], AUTO, NOW)[0]!.hint, "laptop · 未登录");
  assert.equal(kindRows([agent("laptop/codex", withQuota([90], 300))], AUTO, NOW)[0]!.hint, "laptop · 在线", "太旧的额度不写");
  assert.equal(kindRows([agent("laptop/codex", withQuota([10])), agent("desktop/codex", withQuota([90, 20]))], AUTO, NOW)[0]!.hint, "laptop、desktop · 在线 · 额度用了 90%", "几台都有额度时写用得最多的（到 80% 就要审批）");
  assert.deepEqual(kindRows(agents, only("laptop/codex"), NOW).filter((r) => r.checked).map((r) => r.kind), ["codex"], "写了设备的也认种类");
  const gone = kindRows([agent("laptop/codex")], only("grok"), NOW);
  assert.deepEqual(gone.at(-1), { kind: "grok", hint: "登记表里没有了", disabled: false, online: null, checked: true }, "只用的那种不在登记表了也列出来，好改掉");
});

test("参与者的状态：在跑的是进行中；开始了 3 小时还没结束的不算在跑；其余照派活记录", () => {
  assert.deepEqual(personStatus(person("laptop/codex", { status: "started", running: true })), { text: "进行中", tone: "busy", icon: "started" });
  assert.deepEqual(personStatus(person("laptop/codex", { status: "started", running: false })), { text: "很久没动静", tone: "muted", icon: "unknown" });
  assert.deepEqual(personStatus(person("laptop/codex", { status: "done" })), { text: "完成", tone: "ok", icon: "done" });
  assert.deepEqual(personStatus(person("laptop/codex", { status: "failed" })), { text: "失败", tone: "bad", icon: "failed" });
  assert.deepEqual(personStatus(person("laptop/codex", { status: "queued" })), { text: "排队中", tone: "wait", icon: "queued" });
});

const tool = (id: string, command: string, result?: string): Item => ({ kind: "tool", id, name: "Bash", input: { command }, result, children: 0 }) as Item;
const task = (toolUseId: string, status: Task["status"]): Task => ({ id: `task-${toolUseId}`, backgrounded: true, status, toolUseId });
const thread = (items: Item[], tasks: Task[] = [], turns = 0) => ({ items, tasks: new Map(tasks.map((t) => [t.id, t])), stats: { turns, durationMs: 0, outputTokens: 0 } }) as Pick<Thread, "items" | "tasks" | "stats">;

test("什么时候重读参与者：Claude 跑 cc-exec 开始、出结果、转后台的跑完、一轮结束都会变；别的命令不变", () => {
  const started = execTick(thread([tool("t1", "cd /mnt/laptop/d/app && cc-exec run laptop task.md")]));
  const done = execTick(thread([tool("t1", "cd /mnt/laptop/d/app && cc-exec run laptop task.md", "已派出")]));
  assert.notEqual(started, done);
  assert.equal(execTick(thread([tool("t1", "cc-exec ask auto q.md", "ok"), tool("t2", "ls -la", "x")])), execTick(thread([tool("t1", "cc-exec ask auto q.md", "ok")])), "别的命令不算");
  const running = execTick(thread([tool("t1", "cc-exec run laptop t.md", "后台")], [task("t1", "running")]));
  assert.notEqual(running, execTick(thread([tool("t1", "cc-exec run laptop t.md", "后台")], [task("t1", "completed")])));
  assert.notEqual(execTick(thread([], [], 1)), execTick(thread([], [], 2)), "一轮结束（子代理里派的也在这时看到）");
  assert.equal(execTick(thread([tool("t3", "echo cc-executor")])), execTick(thread([])), "只认 cc-exec 这个命令");
});

async function connected() {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  await settle();
  hub.emit({ type: "connection", state: "connected" });
  hub.emit({ type: "sessions", sessions: [sessionInfo("s1", true)], mem_available_mb: null, features: ["fork"] });
  hub.emit({ type: "event", session: "s1", class: "durable", seq: 0, payload: JSON.stringify({ type: "system", subtype: "init", session_id: "claude-1", model: "opus" }) });
  return { hub, store, session: store.sessions.get("s1")! };
}

const sessionSets = (hub: ReturnType<typeof fakeHub>) => hub.of("agents").filter((m) => m.op === "session-set").map((m) => JSON.parse(m.body));
const asks = (hub: ReturnType<typeof fakeHub>, op: string) => hub.of("agents").filter((m) => m.op === op).map((m) => JSON.parse(m.body));

test("对话里的限制存到服务器（session-set，按会话 ID，新格式；自动不存），马上显示；消息原样发出", async () => {
  const { hub, store, session } = await connected();
  store.setCollab(session.id, only("codex"));
  assert.deepEqual(sessionSets(hub), [{ session: "s1", value: { mode: "only", agent: "codex" } }]);
  assert.deepEqual(store.collab(session.id), only("codex"));
  store.sendText(session, "查一下登录为什么失败");
  assert.equal(hub.users()[0]!.body.message.content, "查一下登录为什么失败");
  store.setCollab(session.id, { mode: "none" });
  store.setCollab(session.id, AUTO);
  assert.deepEqual(sessionSets(hub).slice(1), [{ session: "s1", value: { mode: "none" } }, { session: "s1", value: null }]);
});

test("新会话页、还没开始的侧边对话里选的，开会话时先存到新会话的 ID 上，再启动；自动的不用存", async () => {
  const { hub, store, session } = await connected();
  assert.deepEqual(store.collab(NEW_DRAFT), AUTO);
  store.setCollab(NEW_DRAFT, { mode: "none" });
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "none" }, "草稿的限制先记在窗口里");
  assert.equal(sessionSets(hub).length, 0);
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  const id = store.selected!;
  assert.deepEqual(sessionSets(hub), [{ session: id, value: { mode: "none" } }]);
  const order = hub.sent.map((m) => (m.type === "agents" ? `agents:${m.op}` : m.type));
  assert.ok(order.indexOf("agents:session-set") < order.indexOf("start"), "先存限制再启动：第一轮就用得上");
  assert.deepEqual(store.collab(NEW_DRAFT), AUTO, "用掉了，新会话页回到自动");

  store.setCollab(`side:${session.id}`, only("grok"));
  store.forkSession(session, "侧边问题");
  const fork = store.sideSession(session.id)!;
  assert.deepEqual(sessionSets(hub)[1], { session: fork.id, value: { mode: "only", agent: "grok" } });

  store.setCollab(NEW_DRAFT, only("codex"));
  store.setCollab(NEW_DRAFT, AUTO);
  store.newSession("再来一个", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 2, "改回自动的草稿不用存");
});

test("断线时开新会话：草稿里选的限制留着，没发出去也不丢", async () => {
  const { hub, store } = await connected();
  store.setCollab(NEW_DRAFT, { mode: "none" });
  hub.emit({ type: "connection", state: "disconnected" });
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 0);
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "none" }, "重连后再开，限制还在");
});

test("开着的对话：一个请求读参与者和限制；在读时又要读的，回来后再读一次；草稿不读", async () => {
  const { hub, store, session } = await connected();
  assert.deepEqual([store.collab(session.id), store.participants(session.id)], [AUTO, []]);
  store.refreshCollab(session.id);
  store.refreshCollab(session.id);
  assert.deepEqual(asks(hub, "participants"), [{ session: "s1" }]);
  const p = person("laptop/codex", { running: true });
  hub.emit({ type: "agents", op: "participants", json: JSON.stringify({ version: 1, session: "s1", collab: { mode: "none" }, participants: [p] }), error: null });
  assert.deepEqual(store.collab(session.id), { mode: "none" });
  assert.deepEqual(store.participants(session.id), [p]);
  assert.equal(asks(hub, "participants").length, 2, "在读时又要读：回来后再读一次，拿到最新的");
  store.refreshCollab(NEW_DRAFT);
  store.refreshCollab(`side:${session.id}`);
  assert.equal(asks(hub, "participants").length, 2, "草稿没有会话 ID，不读");
});

test("去设备页：切到设备视图、选中那个智能体；不带就是总览", async () => {
  const { store } = await connected();
  store.openAgents("laptop/codex");
  assert.equal(store.view, "agents");
  assert.equal(store.agents.selected, "laptop/codex");
  store.openAgents();
  assert.equal(store.agents.selected, "auto");
});
