/**
 * 群聊式显示的组件（12-16「协同」放开权限，用户定；设计仓库 `plans/agents-open.md` 第 9 条）：Claude 那一段前面的标志行、
 * 派活和讨论那一行（Claude 做的事：谁、做什么、状态，在做时读秒）、别家的一条（讨论的回答、派活的结论、请示卡片）。
 * 长的先显示几行，“展开全文”。哪条放哪、前面标不标 Claude 都在 `groupChat.ts`；对话里怎么摆在 `Thread.tsx`。
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AgentIcon, ClaudeIcon } from "./AgentIcon.tsx";
import { agentName, agentText, clockText, deviceName, isTime, zh, type Approval } from "./agents.ts";
import type { ExecState, ExecStatus } from "./collabSteps.ts";
import { Elapsed } from "./Common.tsx";
import { isLive, resultParts, type GroupEntry } from "./groupChat.ts";
import { Icon } from "./Icon.tsx";
import { linkify, Markdown } from "./Markdown.tsx";
import { formatDuration } from "./model.ts";
import { pageVisible } from "./platform.ts";
import { Step } from "./Step.tsx";
import type { Store } from "./store.ts";

type CallEntry = Extract<GroupEntry, { kind: "call" }>;
type AnswerEntry = Extract<GroupEntry, { kind: "answer" }>;
type ResultEntry = Extract<GroupEntry, { kind: "result" }>;
type RequestEntry = Extract<GroupEntry, { kind: "request" }>;
type Output = { text: string | null; error: string | null };

/** 后台在跑时每隔这么久再读一次输出（同后台任务窗格），各家的话才跟得上。 */
const OUTPUT_REFRESH = 3000;

/** 状态的颜色：好、要你看、出了问题、在做、没下文。 */
export const TONE: Record<ExecStatus, string> = {
  done: "ok",
  running: "live",
  background: "live",
  approval: "warn",
  queued: "warn",
  declined: "warn",
  problems: "bad",
  failed: "bad",
  blocked: "bad",
  cancelled: "quiet",
  unknown: "quiet",
};

/** Claude 那一段前面：Claude 的标志和名字。 */
export function ClaudeHead() {
  return (
    <div className="gc-head gc-claude">
      <ClaudeIcon size={18} />
      <b>Claude</b>
    </div>
  );
}

/** 名字后面的“在哪台”：服务器上的不写，设备上的写设备名。 */
const placeOf = (agent: string): string => {
  const device = agent.includes("/") ? agent.slice(0, agent.indexOf("/")) : "";
  return device && device !== "server" ? deviceName(device) : "";
};

/** 别家的一条：标志、名字、小字（在哪台、模型、用时…），下面是内容。 */
function AgentMessage({ agent, meta, className, children }: { agent: string; meta: string[]; className?: string; children: ReactNode }) {
  const name = agentName(agent.slice(agent.lastIndexOf("/") + 1));
  return (
    <section className={`gc-msg${className ? ` ${className}` : ""}`} aria-label={`${name}的消息`}>
      <header className="gc-head">
        <AgentIcon kind={agent} size={18} />
        <b>{name}</b>
        {meta.filter(Boolean).length ? <small>{meta.filter(Boolean).join(" · ")}</small> : null}
      </header>
      <div className="gc-card">{children}</div>
    </section>
  );
}

/** 长的先显示几行（量出来超过高度才有“展开全文”）。 */
function Clamp({ text, children }: { text: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 4);
  }, [text, open]);
  return (
    <>
      <div ref={ref} className={`gc-text${open ? "" : " clamped"}${long && !open ? " faded" : ""}`}>{children}</div>
      {long ? (
        <button type="button" className="gc-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "收起" : "展开全文"}<Icon name={open ? "up" : "down"} size={11} />
        </button>
      ) : null}
    </>
  );
}

function Icons({ refs }: { refs: string[] }) {
  if (!refs.length) return <Icon name="agents" size={14} />;
  return (
    <span className="exec-icons" aria-hidden="true">
      {refs.slice(0, 3).map((ref, i) => <AgentIcon key={`${i}-${ref}`} kind={ref} size={14} />)}
    </span>
  );
}

/** 那一行里的名字：服务器上的只写名字（Antigravity），设备上的带设备（laptop 的 ChatGPT）。 */
const whoText = (ref: string): string => (ref.startsWith("server/") ? agentName(ref.slice(ref.indexOf("/") + 1)) : agentText(ref));

/** 那一行写“问谁 / 派谁做什么”；还不知道是谁（auto）写“几个智能体”“自动挑人”。 */
function doingText(entry: CallEntry): string {
  const names = entry.who.filter((w) => w !== "auto").map(whoText).join("、");
  if (entry.call.kind === "talk") return zh("问", names || "几个智能体");
  const doing = entry.call.mode === "ro" ? "只读调查" : "改代码";
  return names ? zh("派", names, doing) : zh("自动挑人", doing);
}

const sameState = (a: ExecState, b: ExecState) =>
  a.status === b.status && a.label === b.label && a.since === b.since && a.reason === b.reason && a.outputPath === b.outputPath && a.output === b.output;

/**
 * 派活、讨论那一行（Claude 做的事）：标志、“问谁 / 派谁做什么：标题”、状态（在做时读秒）。原因（被拦下、失败）、排队的那句写在
 * 下面；输出认不出的能展开看原文。转后台跑的不用展开就去读输出（在跑时定时再读），各家的话才显示得出来。
 */
export const GroupCall = memo(function GroupCall({ entry, output, read }: { entry: CallEntry; output?: Output; read?: (path: string) => void }) {
  const { state } = entry;
  const path = state.output === undefined ? state.outputPath : undefined;
  const running = isLive(state);
  useEffect(() => {
    if (!path || !read) return;
    read(path);
    if (!running) return;
    const timer = setInterval(() => { if (pageVisible()) read(path); }, OUTPUT_REFRESH);
    return () => clearInterval(timer);
  }, [path, read, running]);
  const tail = (
    <span className={`exec-status ${TONE[state.status]}`}>
      {state.label}
      {running && state.since ? <> · <Elapsed since={state.since} /></> : null}
    </span>
  );
  const label = <>{doingText(entry)}：<span className="exec-title">{entry.title}</span></>;
  // 原文只有一行、和原因一样时不用再展开。
  const raw = entry.raw !== null && entry.raw.trim() !== (state.reason ?? "").trim() ? entry.raw : null;
  const unread = path && !output?.text ? (output?.error ? `看不到输出：${output.error}` : read ? "" : "转到后台跑了，这里看不到输出。") : "";
  return (
    <div className="gc-call">
      <Step icon={<Icons refs={entry.who.filter((w) => w !== "auto")} />} label={label} tail={tail} className={`exec-step ${TONE[state.status]}`} anchor={entry.tool.id}>
        {raw ? <div className="body exec-body"><pre className="output">{linkify(raw)}</pre></div> : undefined}
      </Step>
      {state.reason ? <p className={`gc-reason ${TONE[state.status]}`}>{state.reason}</p> : null}
      {entry.note ? <p className="gc-reason warn">{entry.note}</p> : null}
      {unread ? <p className="gc-reason quiet">{unread}</p> : null}
    </div>
  );
}, (a, b) => a.entry.tool === b.entry.tool && a.entry.title === b.entry.title && a.entry.who.join() === b.entry.who.join() && a.entry.raw === b.entry.raw
  && a.entry.note === b.entry.note && sameState(a.entry.state, b.entry.state) && a.output === b.output && a.read === b.read);

/** 讨论里一家的回答：原话（长的先显示几行），没答出来写原因。 */
export const AgentAnswer = memo(function AgentAnswer({ entry }: { entry: AnswerEntry }) {
  const meta = [placeOf(entry.agent), entry.model, entry.seconds !== undefined ? `用时 ${formatDuration(entry.seconds * 1000)}` : ""];
  return (
    <AgentMessage agent={entry.agent} meta={meta} className={entry.error !== undefined ? "bad" : undefined}>
      {entry.error !== undefined ? <p className="gc-bad">没答出来：{entry.error}</p> : (
        <Clamp text={entry.text}><Markdown text={entry.text || "（没有内容）"} /></Clamp>
      )}
    </AgentMessage>
  );
}, (a, b) => a.entry.agent === b.entry.agent && a.entry.text === b.entry.text && a.entry.error === b.entry.error && a.entry.model === b.entry.model && a.entry.seconds === b.entry.seconds);

/** 派活的结论：它的汇报（长的先显示几行），服务器加的状态、把关统计一行一条，下面一行自动核对（点开看明细）和派活编号。 */
export const AgentResult = memo(function AgentResult({ entry }: { entry: ResultEntry }) {
  const { run, state } = entry;
  const meta = [placeOf(entry.agent), state.label, run.seconds !== undefined ? `用时 ${formatDuration(run.seconds * 1000)}` : ""];
  const verdict = run.verdict === "pass" ? "自动核对：通过" : run.verdict === "problems" ? "自动核对：有问题" : "自动核对";
  const { report, notes } = resultParts(run.conclusion ?? "");
  return (
    <AgentMessage agent={entry.agent} meta={meta} className={TONE[state.status]}>
      <Clamp text={report}><Markdown text={report || "（它没写结论）"} /></Clamp>
      {notes.length ? (
        <ul className="gc-notes">{notes.map((line, i) => <li key={i} className={line.startsWith("✗") ? "bad" : undefined}>{line}</li>)}</ul>
      ) : null}
      {run.check !== undefined ? (
        <Step icon={run.verdict === "problems" ? "alert" : "check"} label={verdict} className={`gc-check ${run.verdict === "problems" ? "bad" : "ok"}`}>
          <pre className="output exec-check">
            {run.check.split("\n").map((line, i) => <span key={i} className={/^\s*✗/.test(line) ? "bad" : /^\s*✓/.test(line) ? "ok" : undefined}>{line}{"\n"}</span>)}
          </pre>
        </Step>
      ) : null}
      {run.id ? <small className="gc-foot">派活编号 {run.id}</small> : null}
    </AgentMessage>
  );
}, (a, b) => a.entry.run === b.entry.run && a.entry.agent === b.entry.agent && sameState(a.entry.state, b.entry.state));

/** 现在几点：每 15 秒刷新一次，到 `until` 那一刻再刷新一次（请示到时间的那一刻按钮就收起）。 */
function useNow(until: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => { if (pageVisible()) setNow(Date.now()); }, 15_000);
    const left = until - Date.now();
    const end = left > 0 && left < 2 ** 31 - 1 ? setTimeout(() => setNow(Date.now()), left + 50) : undefined;
    return () => {
      clearInterval(timer);
      if (end !== undefined) clearTimeout(end);
    };
  }, [until]);
  return now;
}

/** 还剩几分钟。 */
function leftText(left: number): string {
  const minutes = Math.floor(left / 60_000);
  return `${minutes ? `还剩 ${minutes} 分钟` : "不到 1 分钟"}，没人点按拒绝`;
}

const VERB: Record<string, string> = { allowed: "批准了", denied: "拒绝了" };
const WHO: Record<string, string> = { ui: "你", bot: "你在「派活」对话里", cli: "命令行" };

/** 定了以后那一行：谁、批准还是拒绝、几点；没人点的写按拒绝处理。 */
export function decidedText(a: Pick<Approval, "status" | "by" | "decided_at">): string {
  const at = isTime(a.decided_at) ? ` · ${clockText(a.decided_at)}` : "";
  if (a.status === "expired") return `10 分钟没人点，按拒绝处理${at}`;
  return `${WHO[a.by] ?? "别处"}${VERB[a.status] ?? a.status}${at}`;
}

/** 请示：要做什么、为什么问你，批准 / 拒绝和还剩几分钟；定了写谁定的。群聊和 bot「派活」对话里各一张，先点的算数。 */
export function AgentRequest({ entry, store }: { entry: RequestEntry; store?: Store }) {
  const a = entry.approval;
  const save = store?.agents.decision(a.id) ?? { saving: false, error: null };
  const expires = Date.parse(a.expires);
  const now = useNow(expires);
  const open = a.status === "pending" && expires > now;
  const meta = [placeOf(a.agent), "请示", isTime(a.created) ? clockText(a.created) : ""];
  return (
    <AgentMessage agent={a.agent} meta={meta} className={`gc-request${open ? " open" : ""}`}>
      <p className="gc-ask-what">{a.where === "box" ? "要在服务器的沙箱里做：" : "要在电脑上执行："}</p>
      <div className="cmd">{a.what}</div>
      {a.why ? <p className="gc-why">为什么问你：{a.why}</p> : null}
      {a.status === "pending" && open && store ? (
        <div className="actions">
          <button type="button" className="btn solid" disabled={save.saving} onClick={() => store.agents.decide(a.id, "allow")}>批准</button>
          <button type="button" className="btn quiet" disabled={save.saving} onClick={() => store.agents.decide(a.id, "deny")}>拒绝</button>
          <small className="gc-left">{save.saving ? "正在提交…" : leftText(expires - now)}</small>
        </div>
      ) : (
        <p className={`gc-decided ${a.status === "allowed" ? "ok" : "warn"}`}>{a.status === "pending" ? "到时间了，按拒绝处理" : decidedText(a)}</p>
      )}
      {save.error ? <p className="gc-bad"><Icon name="alert" size={12} />没有提交上：{save.error}</p> : null}
    </AgentMessage>
  );
}
