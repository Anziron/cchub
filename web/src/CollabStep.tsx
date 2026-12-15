/**
 * 对话里 Claude 派活（`cc-exec run`）、找人讨论（`cc-exec ask`）的那一步（「协同」C，12-15 用户定）：单独一块，不混进
 * “用了 N 个工具”。一行写谁（标志 + 名字）、做什么、状态（在做时读秒）；默认收起，展开看各家原话或执行器的结论和自动核对。
 * 规则（认命令、解析输出、定状态、取标题）都在 `collabSteps.ts`。
 */
import { memo, useEffect, useMemo } from "react";
import { AgentIcon } from "./AgentIcon.tsx";
import { agentText, zh } from "./agents.ts";
import { execContext, execState, execTitle, parseOutput, type DispatchOutput, type ExecCall, type ExecState, type ExecStatus, type TalkOutput } from "./collabSteps.ts";
import { Elapsed } from "./Common.tsx";
import { Icon } from "./Icon.tsx";
import { linkify, Markdown } from "./Markdown.tsx";
import { formatDuration, type Item, type ToolItem } from "./model.ts";
import { pageVisible } from "./platform.ts";
import { Step } from "./Step.tsx";
import type { Session, Store } from "./store.ts";

/** 后台在跑时，展开着的块每隔这么久再读一次输出（同后台任务窗格）。 */
const OUTPUT_REFRESH = 3000;

/** 状态的颜色：好、要你看、出了问题、在做、没下文。 */
const TONE: Record<ExecStatus, string> = {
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

type Output = { text: string | null; error: string | null };
type Parsed = { talk: TalkOutput | null; run: DispatchOutput | null };

/** 去掉对象后面的 `:模型`、`@强度`，只留是谁。 */
const who = (target: string) => target.replace(/[:@].*$/, "");

/** 一行上写谁：输出里有就照它（具体到哪台），没有照命令写的（讨论的 auto 写“几个智能体”）。 */
function people(call: ExecCall, parsed: Parsed): string[] {
  if (call.kind === "dispatch") {
    const run = parsed.run;
    return [run?.device ? `${run.device}/${run.exec ?? call.targets[0]}` : call.targets[0]!];
  }
  const talk = parsed.talk;
  const asked = talk?.asked.length ? talk.asked : talk?.answers.map((a) => a.agent) ?? [];
  if (asked.length) return asked;
  return call.targets.includes("auto") ? [] : call.targets.map(who);
}

function Icons({ refs }: { refs: string[] }) {
  if (!refs.length) return <Icon name="agents" size={14} />;
  return (
    <span className="exec-icons" aria-hidden="true">
      {refs.slice(0, 3).map((ref, i) => <AgentIcon key={`${i}-${ref}`} kind={ref} size={14} />)}
    </span>
  );
}

function TalkView({ talk, running }: { talk: TalkOutput; running: boolean }) {
  return (
    <div className="exec-talk">
      {talk.answers.length ? talk.answers.map((a, i) => (
        <section key={`${i}-${a.agent}`} className="exec-answer">
          <h5>
            <AgentIcon kind={a.agent} size={14} />
            <span>{agentText(a.agent)}</span>
            <small>{[a.model, a.seconds != null ? `用时 ${formatDuration(a.seconds * 1000)}` : ""].filter(Boolean).join(" · ")}</small>
          </h5>
          {a.error ? <p className="exec-bad">没答出来：{a.error}</p> : <Markdown text={a.text || "（没有内容）"} />}
        </section>
      )) : <p>{running ? "还在问，都答完后这里显示各家原话。" : "还没有回答。"}</p>}
      {talk.id ? <small className="exec-foot">讨论编号 {talk.id}{talk.round ? ` · 第 ${talk.round} 轮` : ""}</small> : null}
    </div>
  );
}

function RunView({ run, running }: { run: DispatchOutput; running: boolean }) {
  if (run.queued) return <p>{run.queued}</p>;
  const foot = [
    run.device ? agentText(`${run.device}/${run.exec ?? "codex"}`) : "",
    run.how ?? "",
    run.seconds != null ? `用时 ${formatDuration(run.seconds * 1000)}` : "",
    run.id ? `派活编号 ${run.id}` : "",
  ].filter(Boolean);
  return (
    <div className="exec-run">
      {run.conclusion !== undefined ? (
        <>
          <h5>结论</h5>
          <Markdown text={run.conclusion || "（执行器没写结论）"} />
        </>
      ) : null}
      {run.check !== undefined ? (
        <>
          <h5>自动核对</h5>
          <pre className="output exec-check">
            {run.check.split("\n").map((line, i) => <span key={i} className={/^\s*✗/.test(line) ? "bad" : /^\s*✓/.test(line) ? "ok" : undefined}>{line}{"\n"}</span>)}
          </pre>
        </>
      ) : null}
      {running && run.conclusion === undefined ? <p>还在做，做完后这里显示结论和自动核对。</p> : null}
      {run.verdict ? <p className={run.verdict === "pass" ? "exec-ok" : "exec-bad"}>{run.verdict === "pass" ? "核对通过" : "核对有问题，见上面的 ✗"}</p> : null}
      {foot.length ? <small className="exec-foot">{foot.join(" · ")}</small> : null}
    </div>
  );
}

/** 展开后的内容。转后台跑的展开时才找 hubd 读输出，在跑时定时再读。 */
function ExecBody({ state, text, error, parsed, read }: { state: ExecState; text: string | null; error: string | null; parsed: Parsed; read?: (path: string) => void }) {
  const path = state.output === undefined ? state.outputPath : undefined;
  const running = state.status === "running";
  useEffect(() => {
    if (!path || !read) return;
    read(path);
    if (!running) return;
    const timer = setInterval(() => { if (pageVisible()) read(path); }, OUTPUT_REFRESH);
    return () => clearInterval(timer);
  }, [path, read, running]);
  const content = parsed.talk ? (
    <TalkView talk={parsed.talk} running={running} />
  ) : parsed.run ? (
    <RunView run={parsed.run} running={running} />
  ) : text ? (
    <pre className="output">{linkify(text)}</pre>
  ) : path && read ? (
    <p>{error ? `看不到输出：${error}` : text === "" ? "还没有输出" : "正在读取…"}</p>
  ) : path ? (
    <p>转到后台跑了，这里看不到输出。</p>
  ) : null;
  return (
    <div className="body exec-body">
      {state.reason ? <p className={state.status === "blocked" || state.status === "failed" ? "exec-bad" : undefined}>{state.reason}</p> : null}
      {content}
    </div>
  );
}

interface Props {
  call: ExecCall;
  state: ExecState;
  title: string;
  /** 转后台跑的输出（`store.execOutputs`），展开后才有。 */
  output?: Output;
  /** 读后台输出；子任务记录里没有（不读）。 */
  read?: (path: string) => void;
  anchor: string;
}

const sameState = (a: ExecState, b: ExecState) =>
  a.status === b.status && a.label === b.label && a.since === b.since && a.reason === b.reason && a.outputPath === b.outputPath && a.output === b.output;

/** 一次派活或讨论：一行（标志、谁、做什么、状态），展开看原话或结论。 */
export const CollabStep = memo(function CollabStep({ call, state, title, output, read, anchor }: Props) {
  const text = state.output ?? output?.text ?? null;
  const parsed = useMemo<Parsed>(() => (text == null ? { talk: null, run: null } : parseOutput(call, text)), [text, call]);
  const refs = people(call, parsed);
  const names = refs.length ? refs.map(agentText).join("、") : "几个智能体";
  const doing = call.kind === "talk" ? zh("问", names) : zh("派", names, call.mode === "rw" ? "改代码" : "只读调查");
  const label = <>{doing}：<span className="exec-title">{title}</span></>;
  const tail = (
    <span className={`exec-status ${TONE[state.status]}`}>
      {state.label}
      {state.status === "running" && state.since ? <> · <Elapsed since={state.since} /></> : null}
    </span>
  );
  // 还在前台跑、等你批准（卡片就在下面）、没有结果的，和什么都没输出的没什么可展开。
  const quiet = (state.status === "running" && !state.outputPath) || state.status === "approval" || state.status === "unknown" || (!state.reason && !text && !state.outputPath);
  return (
    <Step icon={<Icons refs={refs} />} label={label} tail={tail} className={`exec-step ${TONE[state.status]}`} anchor={anchor}>
      {quiet ? undefined : <ExecBody state={state} text={text} error={output?.error ?? null} parsed={parsed} read={read} />}
    </Step>
  );
}, (a, b) => a.call === b.call && a.title === b.title && a.anchor === b.anchor && a.output === b.output && a.read === b.read && sameState(a.state, b.state));

const readers = new WeakMap<Store, (path: string) => void>();
/** 每个 store 一个读输出的函数，块的 memo 才不会每次都当成变了。 */
function readerOf(store: Store): (path: string) => void {
  let read = readers.get(store);
  if (!read) {
    read = (path) => store.readExecOutput(path);
    readers.set(store, read);
  }
  return read;
}

const titles = new WeakMap<object, string>();
/** 标题按调用的 input 记住：写任务单的那一步在调用之前，之后不会变。 */
function titleOf(items: readonly Item[], tool: ToolItem, call: ExecCall): string {
  let title = titles.get(tool.input);
  if (title === undefined) {
    title = execTitle(items, tool, call);
    titles.set(tool.input, title);
  }
  return title;
}

/** 对话里的一块：从会话里找这次调用的任务、审批卡片，算出状态（转后台跑的读回输出后，按输出补判）。 */
export function ExecBlock({ tool, call, store, session }: { tool: ToolItem; call: ExecCall; store: Store; session: Session }) {
  const thread = session.thread;
  const first = execState(call, tool, execContext(thread, tool));
  const output = first.outputPath ? store.execOutputs.get(first.outputPath) : undefined;
  const state = output?.text ? execState(call, tool, execContext(thread, tool, output.text)) : first;
  return <CollabStep call={call} state={state} title={titleOf(thread.items, tool, call)} output={output} read={readerOf(store)} anchor={tool.id} />;
}

/** 子任务记录里的一块：没有后台任务信息，只看工具结果。 */
export function TranscriptExec({ items, tool, call }: { items: readonly Item[]; tool: ToolItem; call: ExecCall }) {
  return <CollabStep call={call} state={execState(call, tool)} title={titleOf(items, tool, call)} anchor={tool.id} />;
}
