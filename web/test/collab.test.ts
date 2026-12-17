// 输入框「协同」：开关 → 自动 / 手动 → 手动选哪家、再可选模型（用户 12-15 晚定，存在服务器上，见 collab.ts 开头）。
import { fakeHub, sessionInfo, settle, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { autoHint, collabButton, collabLabel, defaultCollab, kindRows, modelChoices } from "../src/collab.ts";
import type { AgentInfo, AgentList, Collab, Participant } from "../src/agents.ts";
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
  // 同 cc-agents 的默认：可改；codex 放行公司项目；设备上只有 codex 接派活，服务器上的都接。
  tier: "write", company: key.endsWith("/codex"), works: key.startsWith("server/") || key.endsWith("/codex"), ...extra,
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

const models = (...ids: [string, string][]) => ids.map(([id, name]) => ({ id, name, desc: `${name} 的说明`, notes: "", efforts: [], relay: null }));
const list = (auto: boolean, agents: AgentInfo[]): Pick<AgentList, "settings" | "agents"> => ({ settings: { auto, daily_cap: 20, tz: "Asia/Shanghai", gate_model: "haiku" }, agents });
const codexes = [
  agent("laptop/codex", { model: "gpt-6.3-astra", models: models(["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.2-sol", "GPT-6.2-Sol"]) }),
  agent("desktop/codex", { model: "gpt-6.2-sol", models: models(["gpt-6.2-sol", "GPT-6.2-Sol"], ["gpt-6-luna", "GPT-6-Luna"]) }),
];

test("按钮：开着自动是两个人的图标加“自动”；手动是那家的标志和显示名（codex 叫 ChatGPT），选了模型带上模型名（登记表里有显示名就用它）；关着是禁止图标加“已关”", () => {
  assert.deepEqual(collabButton(AUTO), { text: "自动", icon: "agents", logo: null });
  assert.deepEqual(collabButton(only("codex")), { text: "ChatGPT", icon: null, logo: "codex" });
  assert.deepEqual(collabButton(only("laptop/codex", "gpt-6.2-sol"), codexes), { text: "ChatGPT · GPT-6.2-Sol", icon: null, logo: "codex" });
  assert.deepEqual(collabButton(only("codex", "gpt-7-new")), { text: "ChatGPT · gpt-7-new", icon: null, logo: "codex" }, "登记表没读到或没有这个模型：写模型 ID");
  assert.deepEqual(collabButton({ mode: "none" }), { text: "已关", icon: "ban", logo: null });
});

test("悬停说明：开着自动、手动（带模型和旧 exe 存的强度）、关着", () => {
  assert.equal(collabLabel(AUTO), "协同：开着，自动");
  assert.equal(collabLabel(only("codex", "gpt-6.1-sol", "high")), "协同：手动，只用 ChatGPT（gpt-6.1-sol · high）");
  assert.equal(collabLabel(only("laptop/codex")), "协同：手动，只用 laptop 的 ChatGPT");
  assert.equal(collabLabel({ mode: "none" }), "协同：关着");
});

test("“自动”下面那行写 Claude 会派给谁、问谁（只算能用的，两台同种算一个）；都用不了、登记表没读到各有一句；和“新对话默认”无关", () => {
  const all = [agent("laptop/codex"), agent("desktop/codex"), agent("laptop/grok", { enabled: false }), agent("server/antigravity")];
  assert.equal(autoHint(list(false, all)), "Claude 自己挑：派活给 ChatGPT、Antigravity，讨论问 ChatGPT、Antigravity", "这个对话开着就照开着说，默认关也一样（12-16 起服务器上的也接派活）");
  assert.equal(autoHint(list(true, [agent("server/antigravity", { works: false }), agent("laptop/codex", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } })])),
    "Claude 自己挑：讨论问 Antigravity", "暂停中的 ChatGPT 不算，没有能派活的就只写讨论");
  assert.equal(autoHint(list(true, [agent("server/antigravity")])), "Claude 自己挑：派活给 Antigravity，讨论问 Antigravity", "12-16 起服务器上的也接派活（按 works）");
  assert.equal(autoHint(list(true, [agent("laptop/codex", { talk: false })])), "Claude 自己挑：派活给 ChatGPT", "不接讨论的只写派活");
  assert.equal(autoHint(list(true, [agent("laptop/grok", { login: "未登录" })])), "现在没有能用的智能体，Claude 自己做");
  assert.equal(autoHint(undefined), "Claude 自己挑派活、找谁讨论", "登记表还没读到");
});

test("没设过的对话（新会话页、侧边对话的草稿）跟“新对话默认”：开是自动，关是关着；登记表没读到按开（服务器的默认）", () => {
  assert.deepEqual(defaultCollab(list(true, [])), AUTO);
  assert.deepEqual(defaultCollab(list(false, [])), { mode: "none" });
  assert.deepEqual(defaultCollab(undefined), AUTO);
});

test("手动选了一家后能选的模型：这种各台的模型合在一起（同 ID 算一个），默认写托管给能用的那台定的；选中的打勾", () => {
  const got = modelChoices(codexes, only("codex", "gpt-6-luna"));
  assert.deepEqual(got.rows.map((r) => [r.id, r.name, r.checked]), [["gpt-6.3-astra", "GPT-6.3-Astra", false], ["gpt-6.2-sol", "GPT-6.2-Sol", false], ["gpt-6-luna", "GPT-6-Luna", true]]);
  assert.equal(got.fallback, "GPT-6.3-Astra", "托管的默认：能用的第一台的默认模型");
  assert.equal(modelChoices([{ ...codexes[0]!, enabled: false }, codexes[1]!], only("codex")).fallback, "GPT-6.2-Sol", "停用的那台不算");
  assert.deepEqual(modelChoices(codexes, only("desktop/codex")).rows.map((r) => r.id), ["gpt-6.2-sol", "gpt-6-luna"], "写了设备的只列那一台的");
  assert.equal(modelChoices([agent("laptop/grok", { models: models(["grok-4", "Grok 4"]) })], only("grok")).rows.length, 1, "只有一个模型：界面不出“模型”那行");
  assert.deepEqual(modelChoices(codexes, AUTO).rows, [], "不是手动就没有");
});

test("选单里各家按种类一行（codex、grok、antigravity 在前，别的种类按名字排在后面），每行只写名字；这一种都用不了的写一个原因、不能选；选中的那种打勾", () => {
  const agents = [
    agent("laptop/qwen"), agent("laptop/codex", withQuota([25.4, 10])), agent("desktop/codex", { online: false }),
    agent("laptop/grok", { pause: { kind: "login", reason: "登录失效", at: ago(60), until: null } }),
    agent("server/antigravity", { enabled: false }), agent("desktop/codex2", { exec: "codex", key: "desktop/codex2", billing: "metered", online: false }),
    agent("laptop/cursor"),
  ];
  assert.deepEqual(kindRows(agents, AUTO), [
    { kind: "codex", reason: "", disabled: false, checked: false },
    { kind: "grok", reason: "暂停中", disabled: true, checked: false },
    { kind: "antigravity", reason: "已停用", disabled: true, checked: false },
    { kind: "cursor", reason: "", disabled: false, checked: false },
    { kind: "qwen", reason: "", disabled: false, checked: false },
  ], "12-15 去掉的 cursor 不再排在前面");
  assert.equal(kindRows([agent("laptop/codex", { login: "未登录" })], AUTO)[0]!.reason, "未登录");
  assert.equal(kindRows([agent("laptop/codex", { login: "未登录" }), agent("desktop/codex")], AUTO)[0]!.reason, "", "有一台能用就能选");
  assert.deepEqual(kindRows(agents, only("laptop/codex")).filter((r) => r.checked).map((r) => r.kind), ["codex"], "写了设备的也认种类");
  const gone = kindRows([agent("laptop/codex")], only("grok"));
  assert.deepEqual(gone.at(-1), { kind: "grok", reason: "登记表里没有了", disabled: false, checked: true }, "只用的那种不在登记表了也列出来，好改掉");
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
  store.setCollab(session.id, only("codex"));
  assert.deepEqual(sessionSets(hub), [{ session: "s1", value: { mode: "only", agent: "codex" } }]);
  assert.deepEqual(store.collab(session.id), only("codex"));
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

  store.setCollab(NEW_DRAFT, only("codex"));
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
  const p = person("laptop/codex", { running: true });
  hub.emit({ type: "agents", op: "participants", json: JSON.stringify({ version: 1, session: "s1", collab: { mode: "none" }, participants: [p] }), error: null });
  assert.deepEqual(store.collab(session.id), { mode: "none" });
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
