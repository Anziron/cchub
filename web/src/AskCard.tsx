import { useEffect, useState } from "react";
import { questionRecord, SKIPPED } from "./answers.ts";
import { Icon } from "./Icon.tsx";
import { LinkChips, linkify, Markdown } from "./Markdown.tsx";
import { ownsChatInput } from "./platform.ts";
import { describeTool, type Ask, type Question, type ToolItem } from "./model.ts";
import { Step } from "./Step.tsx";
import type { Session, Store } from "./store.ts";

interface Props {
  ask: Ask;
  session: Session;
  store: Store;
}

function Head({ text }: { text: string }) {
  return <div className="ask-head"><span className="dot wait" />{text}</div>;
}

function inTextField(): boolean {
  const tag = document.activeElement?.tagName;
  return tag === "TEXTAREA" || tag === "INPUT";
}

/** 已经回过，或同步中（卡片可能早就在别处回答过了，追上之前不能回）。 */
const locked = ({ ask, session }: Props) => ask.sent || session.syncing;

function Approval({ ask, session, store }: Props) {
  const allow = () => store.allow(session, ask);
  const deny = () => store.deny(session, ask, "用户拒绝了这次操作");
  const off = locked({ ask, session, store });
  // 只有焦点不在输入框时才响应，打字时按回车不会误批准。
  useEffect(() => {
    if (off) return;
    const onKey = (event: KeyboardEvent) => {
      if (inTextField() || !ownsChatInput(session.id, store.selected)) return;
      if (event.key === "Enter" && document.activeElement?.closest("button")) return;
      if (event.key === "Enter") allow();
      else if (event.key === "Escape") deny();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  const { verb, target } = describeTool({ name: ask.toolName, input: ask.input }, session.cwd);
  const command = ask.toolName === "Bash" ? String(ask.input.command ?? "") : target;
  return (
    <article className="ask">
      <Head text="需要你批准" />
      <h3>{ask.toolName === "Bash" ? "运行这条命令？" : `允许${verb}？`}</h3>
      {ask.description ? <p>{ask.description}</p> : null}
      <div className="cmd">{command || JSON.stringify(ask.input, null, 2)}</div>
      <div className="actions">
        <button className="btn solid" disabled={off} onClick={allow}>允许<kbd>↵</kbd></button>
        {ask.suggestions?.length ? (
          <button className="btn ghost" disabled={off} onClick={() => store.allow(session, ask, true)}>总是允许</button>
        ) : null}
        <button className="btn quiet" disabled={off} onClick={deny}>拒绝<kbd>Esc</kbd></button>
      </div>
    </article>
  );
}

/**
 * 问题全文：照正文的样式分段（单个换行也换行），网址显示成“打开 / 复制”，长串在卡片里折行（12-21 用户定）。Claude 按全局规则
 * 把要你照着做的命令、网址写在问题里：一轮中途写在卡片外的话会被改写成摘要，可能丢。
 */
function QuestionText({ text }: { text: string }) {
  return <div className="q"><LinkChips.Provider value={true}><Markdown text={text} breaks /></LinkChips.Provider></div>;
}

function QuestionBlock({ question, value, onChange, disabled }: { question: Question; value: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const [other, setOther] = useState("");
  const toggle = (label: string) => {
    if (!question.multiSelect) onChange([label]);
    else onChange(value.includes(label) ? value.filter((v) => v !== label) : [...value, label]);
  };
  return (
    <div className="question">
      {question.header ? <h3>{question.header}</h3> : null}
      <QuestionText text={question.question} />
      {question.options.map((option, i) => (
        <button key={option.label} className={`choice${value.includes(option.label) ? " on" : ""}`} disabled={disabled} onClick={() => toggle(option.label)}>
          <em>{i + 1}</em>
          <span><b>{option.label}</b>{option.description ? <small>{option.description}</small> : null}</span>
        </button>
      ))}
      <input
        className="other"
        placeholder="其他答案"
        disabled={disabled}
        value={other}
        onChange={(event) => {
          setOther(event.target.value);
          onChange(event.target.value ? [event.target.value] : []);
        }}
      />
    </div>
  );
}

function Questions({ ask, session, store }: Props) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const ready = ask.questions.length > 0 && ask.questions.every((q) => answers[q.question]?.length);
  const off = locked({ ask, session, store });
  const submit = () => {
    const joined = Object.fromEntries(Object.entries(answers).map(([q, v]) => [q, v.join(", ")]));
    store.answer(session, ask, joined);
  };
  return (
    <article className="ask">
      <Head text={ask.questions.length > 1 ? `它有 ${ask.questions.length} 个问题` : "它有个问题"} />
      {ask.questions.map((question) => (
        <QuestionBlock
          key={question.question}
          question={question}
          value={answers[question.question] ?? []}
          disabled={off}
          onChange={(next) => setAnswers((all) => ({ ...all, [question.question]: next }))}
        />
      ))}
      <div className="actions">
        <button className="btn solid" disabled={!ready || off} onClick={submit}>回答</button>
        <button className="btn quiet" disabled={off} onClick={() => store.deny(session, ask, SKIPPED)}>跳过</button>
      </div>
    </article>
  );
}

function Plan({ ask, session, store }: Props) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const off = locked({ ask, session, store });
  return (
    <article className="ask">
      <Head text="方案等你确认" />
      {/* 第一次请求可能没有方案内容。 */}
      {ask.plan ? <div className="plan"><Markdown text={ask.plan} /></div> : <h3>它准备开始执行</h3>}
      {revising ? (
        <textarea className="other" rows={3} autoFocus placeholder="哪里要改？" value={feedback} onChange={(event) => setFeedback(event.target.value)} />
      ) : null}
      <div className="actions">
        {revising ? (
          <>
            <button className="btn solid" disabled={!feedback.trim() || off} onClick={() => store.deny(session, ask, feedback)}>发送修改意见</button>
            <button className="btn quiet" onClick={() => setRevising(false)}>取消</button>
          </>
        ) : (
          <>
            <button className="btn solid" disabled={off} onClick={() => store.allow(session, ask)}>批准并开始</button>
            <button className="btn ghost" disabled={off} onClick={() => setRevising(true)}>要求修改</button>
          </>
        )}
      </div>
    </article>
  );
}

export function AskCard(props: Props) {
  const { ask, session } = props;
  return (
    <>
      {ask.kind === "plan" ? <Plan {...props} /> : ask.kind === "question" ? <Questions {...props} /> : <Approval {...props} />}
      {session.syncing && !ask.sent ? <div className="sent syncing-note">正在同步会话，同步完才能回复（可能已经在别处回答过）</div> : null}
      {ask.expired ? <div className="sent failed"><Icon name="alert" size={12} />已失效：进程已结束</div> : null}
      {ask.sent && !ask.expired ? <div className="sent"><Icon name="up" size={12} />已发送，等它继续</div> : null}
      {ask.sent && ask.reply ? <div className="sent">你回复：{ask.reply}</div> : null}
      {ask.error ? <div className="sent failed"><Icon name="alert" size={12} />没有发出：{ask.error}</div> : null}
    </>
  );
}

const RECORD_ICON = { answered: "check", replied: "compose", skipped: "minus", none: "minus" } as const;

/**
 * 答完的提问在原位留一行“标题：你答 …”（12-21 用户定）：不并进“用了 N 个工具”，点开看完整问题和你的回答。
 * 还在等你回答时不画（卡片代表它）。哪种情况写什么见 `answers.ts`。
 */
export function AnsweredQuestion({ tool }: { tool: ToolItem }) {
  const record = questionRecord(tool);
  if (!record) return null;
  const known = record.rows.some((row) => row.answer !== undefined);
  return (
    <Step icon={RECORD_ICON[record.status]} label={record.summary} className={`qa qa-${record.status}`} anchor={tool.id}>
      <div className="body answered-body">
        {record.rows.map((row, i) => (
          <div key={i} className="answered-q">
            <h4>{row.title}</h4>
            <QuestionText text={row.question} />
            {row.answer !== undefined ? <p className="answered-a"><small>你答</small>{row.answer}</p> : null}
          </div>
        ))}
        {record.status === "replied" ? <p className="answered-a"><small>你回复</small>{record.reply}</p> : null}
        {record.status === "answered" && !known && tool.result ? <pre className="output">{linkify(tool.result)}</pre> : null}
      </div>
    </Step>
  );
}
