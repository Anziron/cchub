// 输入框「协同」：开关 → 自动 / 手动 → 手动选哪家、再可选模型（用户 12-15 晚定，存在服务器上，见 collab.ts 开头）。
import { fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { agentRows, collabButton, collabLabel, defaultCollab, kindsIn, modelChoices, nobodyUsable } from "../src/collab.ts";
import { setServerNames, type AgentInfo, type AgentList, type Collab, type Participant } from "../src/agents.ts";
import { managedMark } from "../src/managed.ts";
import { mentionTargets } from "../src/mention.ts";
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
  locked: [], version: "", billing: "subscription", pause: null, observed: null, talk: true,
  // 同 cc-agents 的默认：可改；ChatGPT 放行公司项目；设备上只有 ChatGPT 接派活，服务器上的都接。
  tier: "write", company: key.endsWith("/chatgpt"), works: key.startsWith("server/") || key.endsWith("/chatgpt"), ...extra,
});
const person = (agentKey: string, extra: Partial<Participant> = {}): Participant => ({
  agent: agentKey, exec: agentKey.split("/")[1]!, device: agentKey.split("/")[0]!, status: "done", running: false, task: "查一下", task_type: "讨论", talk: "", at: ago(3), updated: ago(2), count: 1, ...extra,
});
const AUTO: Collab = { mode: "auto" };
const only = (agentRef: string, model = "", effort = ""): Collab => ({ mode: "only", agent: agentRef, model, effort });

const models = (...ids: [string, string][]) => ids.map(([id, name]) => ({ id, name, desc: `${name} 的说明`, notes: "", efforts: [], relay: null }));
const list = (auto: boolean, agents: AgentInfo[]): Pick<AgentList, "settings" | "agents"> => ({ settings: { auto, tz: "Asia/Shanghai", gate_model: "haiku" }, agents });
const chatgpts = [
  agent("laptop/chatgpt", { model: "gpt-6.3-astra", models: models(["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.2-sol", "GPT-6.2-Sol"]) }),
  agent("desktop/chatgpt", { model: "gpt-6.2-sol", models: models(["gpt-6.2-sol", "GPT-6.2-Sol"], ["gpt-6-luna", "GPT-6-Luna"]) }),
];

test("按钮：开着自动是两个人的图标加“自动”；手动是那家的标志和显示名，选了模型带上模型名（登记表里有显示名就用它）；关着是禁止图标加“已关”", () => {
  assert.deepEqual(collabButton(AUTO), { text: "自动", icon: "agents", logo: null });
  assert.deepEqual(collabButton(only("chatgpt")), { text: "ChatGPT", icon: null, logo: "chatgpt" });
  assert.deepEqual(collabButton(only("laptop/chatgpt", "gpt-6.2-sol"), chatgpts), { text: "ChatGPT · GPT-6.2-Sol", icon: null, logo: "chatgpt" });
  assert.deepEqual(collabButton(only("chatgpt", "gpt-7-new")), { text: "ChatGPT · gpt-7-new", icon: null, logo: "chatgpt" }, "登记表没读到或没有这个模型：写模型 ID");
  assert.deepEqual(collabButton({ mode: "none" }), { text: "已关", icon: "ban", logo: null });
});

test("没升级的服务器登记表里 ChatGPT 还叫 codex：照样排第一、@ 得到、管它自动升级", () => {
  setServerNames({ codex: { shown: "ChatGPT", aliases: ["codex", "chatgpt"] }, grok: { shown: "Grok", aliases: ["grok"] } });
  try {
    const npm = { ...agent("laptop/codex"), observed: { install: "npm" } as AgentInfo["observed"] };
    assert.deepEqual(kindsIn([agent("laptop/grok"), npm, agent("laptop/cursor")]), ["codex", "grok", "cursor"]);
    assert.deepEqual(mentionTargets([agent("laptop/grok"), npm], "").map((t) => t.name), ["ChatGPT", "Grok"]);
    assert.equal(managedMark(npm, "version")?.managed, true);
  } finally {
    setServerNames({});
  }
});

test("悬停说明：开着自动、手动（带模型和旧 exe 存的强度）、关着", () => {
  assert.equal(collabLabel(AUTO), "协同：开着，自动");
  assert.equal(collabLabel(only("chatgpt", "gpt-6.1-sol", "high")), "协同：手动，只用 ChatGPT（gpt-6.1-sol · high）");
  assert.equal(collabLabel(only("laptop/chatgpt")), "协同：手动，只用 laptop 的 ChatGPT");
  assert.equal(collabLabel({ mode: "none" }), "协同：关着");
});

test("开着自动平时不写说明（用户 12-22：“Claude 自己挑：…”不要了），一个能用的都没有才说一声；登记表没读到不说", () => {
  assert.equal(nobodyUsable(list(true, [agent("laptop/chatgpt"), agent("server/antigravity", { enabled: false })])), false);
  assert.equal(nobodyUsable(list(true, [agent("laptop/grok", { login: "未登录" }), agent("laptop/chatgpt", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } })])), true);
  assert.equal(nobodyUsable(undefined), false);
});

test("没设过的对话（新会话页、侧边对话的草稿）跟“新对话默认”：开是自动，关是关着；登记表没读到按开（服务器的默认）", () => {
  assert.deepEqual(defaultCollab(list(true, [])), AUTO);
  assert.deepEqual(defaultCollab(list(false, [])), { mode: "none" });
  assert.deepEqual(defaultCollab(undefined), AUTO);
});

test("手动时每一台一行（用户 12-22：要写明是哪个设备的）：种类排在一起，服务器上的在前，再是项目那台设备；右边写设备，用不了的写原因、不能选", () => {
  const agents = [
    agent("laptop/qwen"), agent("desktop/chatgpt", { online: false }), agent("laptop/chatgpt"), agent("laptop/grok", { works: false }), agent("server/grok"),
    agent("server/antigravity", { enabled: false }), agent("laptop/cursor", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } }),
  ];
  assert.deepEqual(agentRows(agents, AUTO, "laptop").map((r) => [r.key, r.where, r.disabled]), [
    ["laptop/chatgpt", "laptop", false],
    ["desktop/chatgpt", "desktop · 离线", false],
    ["server/grok", "服务器", false],
    ["laptop/grok", "laptop · 只讨论", false],
    ["server/antigravity", "服务器 · 已停用", true],
    ["laptop/cursor", "laptop · 暂停中", true],
    ["laptop/qwen", "laptop · 只讨论", false],
  ], "设备上的只有 ChatGPT 接派活；离线的能选（派活会排队）");
  assert.equal(agentRows([agent("desktop/chatgpt")], AUTO, "laptop")[0]!.where, "desktop · 只讨论", "别的设备上的做不了这个项目，只能讨论");
  assert.equal(agentRows([agent("desktop/chatgpt")], AUTO, "")[0]!.where, "desktop", "还没选项目时不说");
});

test("打勾：存的是哪台就是哪台；旧版只存了种类的，照服务器会挑的那台；登记表里没有了的也列出来，好改掉", () => {
  const agents = [agent("desktop/chatgpt"), agent("laptop/chatgpt"), agent("laptop/grok"), agent("server/grok")];
  const checked = (c: Collab, device = "laptop") => agentRows(agents, c, device).filter((r) => r.checked).map((r) => r.key);
  assert.deepEqual(checked(only("desktop/chatgpt")), ["desktop/chatgpt"]);
  assert.deepEqual(checked(only("chatgpt")), ["laptop/chatgpt"], "项目那台设备上的");
  assert.deepEqual(checked(only("grok")), ["server/grok"], "服务器上的在前");
  assert.deepEqual(checked(AUTO), []);
  assert.deepEqual(agentRows(agents, only("laptop/old"), "laptop").at(-1), { key: "laptop/old", kind: "old", where: "登记表里没有了", disabled: false, checked: true });
});

test("手动选了一台后能选的模型：只列那一台的，选中的打勾；没选就是 Claude 自己选（用户 12-22），不写官方默认是哪个", () => {
  assert.deepEqual(modelChoices(chatgpts, only("desktop/chatgpt", "gpt-6-luna"), "laptop").map((r) => [r.id, r.name, r.checked]), [["gpt-6.2-sol", "GPT-6.2-Sol", false], ["gpt-6-luna", "GPT-6-Luna", true]]);
  assert.deepEqual(modelChoices(chatgpts, only("chatgpt"), "laptop").map((r) => r.id), ["gpt-6.3-astra", "gpt-6.2-sol"], "旧版只存了种类：照会挑的那台");
  assert.deepEqual(modelChoices(chatgpts, AUTO, "laptop"), []);
  assert.deepEqual(modelChoices(chatgpts, only("laptop/old"), "laptop"), []);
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

test("对话里的「协同」存到服务器（session-set，按会话 ID，新格式；开着自动也明确存），马上显示；消息原样发出", async () => {
  const { hub, store, session } = await connected();
  store.setCollab(session.id, only("chatgpt"));
  assert.deepEqual(sessionSets(hub), [{ session: "s1", value: { mode: "only", agent: "chatgpt" } }]);
  assert.deepEqual(store.collab(session.id), only("chatgpt"));
  store.sendText(session, "查一下登录为什么失败");
  assert.equal(hub.users()[0]!.body.message.content, "查一下登录为什么失败");
  store.setCollab(session.id, { mode: "none" });
  store.setCollab(session.id, AUTO);
  assert.deepEqual(sessionSets(hub).slice(1), [{ session: "s1", value: { mode: "none" } }, { session: "s1", value: { mode: "auto" } }], "开着自动也明确存下");
});

test("新会话页、还没开始的侧边对话里选的，开会话时先存到新会话的 ID 上，再启动；没动过的不存", async () => {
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

  store.setCollab(NEW_DRAFT, only("chatgpt"));
  store.setCollab(NEW_DRAFT, AUTO);
  store.newSession("再来一个", "/mnt/laptop/d/work", "");
  assert.deepEqual(sessionSets(hub)[2], { session: store.selected, value: { mode: "auto" } }, "选过自动的也存：新对话默认关时，这个对话照样开着");
  store.newSession("第三个", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 3, "没动过的草稿跟默认，不存");
});

test("断线时开新会话：草稿里选的限制留着，没发出去也不丢", async () => {
  const { hub, store } = await connected();
  store.setCollab(NEW_DRAFT, { mode: "none" });
  hub.emit({ type: "connection", state: "disconnected" });
  store.newSession("修登录", "/mnt/laptop/d/work", "");
  assert.equal(sessionSets(hub).length, 0);
  assert.deepEqual(store.collab(NEW_DRAFT), { mode: "none" }, "重连后再开，限制还在");
});

test("开着的对话：一个请求读限制（participants，回复里带参与者，界面不再用）；在读时又要读的，回来后再读一次；草稿不读", async () => {
  const { hub, store, session } = await connected();
  assert.deepEqual(store.collab(session.id), AUTO);
  store.refreshCollab(session.id);
  store.refreshCollab(session.id);
  assert.deepEqual(asks(hub, "participants"), [{ session: "s1" }]);
  const p = person("laptop/chatgpt", { running: true });
  hub.emit({ type: "agents", op: "participants", json: JSON.stringify({ version: 1, session: "s1", collab: { mode: "none" }, participants: [p] }), error: null });
  assert.deepEqual(store.collab(session.id), { mode: "none" });
  assert.equal(asks(hub, "participants").length, 2, "在读时又要读：回来后再读一次，拿到最新的");
  store.refreshCollab(NEW_DRAFT);
  store.refreshCollab(`side:${session.id}`);
  assert.equal(asks(hub, "participants").length, 2, "草稿没有会话 ID，不读");
});

test("去设备页：切到设备视图、选中那个智能体；不带就是总览", async () => {
  const { store } = await connected();
  store.openAgents("laptop/chatgpt");
  assert.equal(store.view, "agents");
  assert.equal(store.agents.selected, "laptop/chatgpt");
  store.openAgents();
  assert.equal(store.agents.selected, "auto");
});
