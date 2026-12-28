import { Fragment, useEffect, useReducer, useRef, useState } from "react";
import { answerOf, answersFor, isOneTap, nextQuestion, openQuestion, optionLabel, pickOption, questionRecord, SKIPPED, startAsk, titleOf, typeOther, type AskProgress } from "./answers.ts";
import { Icon } from "./Icon.tsx";
import { LinkChips, linkify, Markdown } from "./Markdown.tsx";
import { isTouch, ownsChatInput } from "./platform.ts";
import { describeTool, type Ask, type Question, type ToolItem } from "./model.ts";
import { Step } from "./Step.tsx";
import type { Session, Store } from "./store.ts";

interface Props {
  ask: Ask;
  session: Session;
  store: Store;
}

function Head({ text, tail }: { text: string; tail?: string }) {
  return <div className="ask-head"><span className="dot wait" />{text}{tail ? <small>{tail}</small> : null}</div>;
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

/** 一个选项：左边是数字键，右边是选中的样子（多选是方框）。示意图、样稿排在它下面，选之前能比着看。 */
function Choice({ option, index, multi, on, disabled, onPick }: { option: Question["options"][number]; index: number; multi: boolean; on: boolean; disabled: boolean; onPick: () => void }) {
  const { text, recommended } = optionLabel(option.label);
  return (
    <>
      <button className={`choice${on ? " on" : ""}`} aria-pressed={on} disabled={disabled} onClick={onPick}>
        <em>{index + 1}</em>
        <span>
          <b>{text}{recommended ? <i className="rec">推荐</i> : null}</b>
          {option.description ? <small>{option.description}</small> : null}
        </span>
        <Mark multi={multi} on={on} />
      </button>
      {option.preview ? <pre className="choice-preview">{option.preview}</pre> : null}
    </>
  );
}

function Mark({ multi, on }: { multi: boolean; on: boolean }) {
  return <i className={`mark${multi ? " many" : ""}`} aria-hidden="true">{on ? <Icon name="check" size={12} /> : null}</i>;
}

/**
 * 提问卡片（12-26 按 ChatGPT、Grok 的样子重做，规矩在 `answers.ts`）：只有一题单选的，点了就是回答；一次几题的一题一题来，
 * 别的题各占一行，答过的写着答案，点一下能回去改，最后一起提交。焦点不在输入框里时数字键能选。
 */
function Questions({ ask, session, store }: Props) {
  const { questions } = ask;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const progress = ask.progress ?? startAsk(questions);
  const { at, picks } = progress;
  const question = questions[at];
  const off = locked({ ask, session, store });
  const oneTap = isOneTap(questions);
  const next = nextQuestion(questions, progress);
  const answered = question !== undefined && answerOf(question, picks[at]!) !== "";
  const save = (to: AskProgress) => {
    ask.progress = to;
    redraw();
  };
  const submit = (of: AskProgress) => {
    const answers = answersFor(questions, of);
    if (answers) store.answer(session, ask, answers);
  };
  // 最后一题点完，焦点挪到“提交”，按回车就交。
  const submitButton = useRef<HTMLButtonElement>(null);
  const toSubmit = useRef(false);
  useEffect(() => {
    if (!toSubmit.current) return;
    toSubmit.current = false;
    submitButton.current?.focus({ preventScroll: true });
  });
  // 这几个都现查锁没锁：发出去到重画之间连点两下，只算第一下。
  const pick = (label: string) => {
    if (!question || locked({ ask, session, store })) return;
    const to = pickOption(questions, progress, label);
    save(to);
    if (oneTap) submit(to);
    else toSubmit.current = !question.multiSelect && nextQuestion(questions, to) === null;
  };
  const proceed = () => {
    if (!answered || locked({ ask, session, store })) return;
    if (next !== null) save(openQuestion(progress, next));
    else submit(progress);
  };
  useEffect(() => {
    if (off) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (inTextField() || !ownsChatInput(session.id, store.selected)) return;
      const option = /^[1-9]$/.test(event.key) ? question?.options[Number(event.key) - 1] : undefined;
      if (!option) return;
      event.preventDefault();
      pick(option.label);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  const many = questions.length > 1;
  return (
    <article className="ask">
      <Head text={many ? `它有 ${questions.length} 个问题` : "它有个问题"} tail={many ? `${at + 1} / ${questions.length}` : undefined} />
      {questions.map((q, i) => {
        const { picked, other } = picks[i]!;
        const multi = q.multiSelect === true;
        if (i !== at) {
          const answer = optionLabel(answerOf(q, picks[i]!)).text;
          return (
            <button key={i} className={`ask-row${answer ? " done" : ""}`} disabled={off} onClick={() => save(openQuestion(progress, i))}>
              <Mark multi={false} on={answer !== ""} /><b>{titleOf(q.question, q.header)}</b><span>{answer}</span>
            </button>
          );
        }
        return (
          <div key={i} className="question">
            {q.header ? <h3>{q.header}</h3> : null}
            <QuestionText text={q.question} />
            <div className="choices">
              {multi ? <small>可以选几项</small> : null}
              {q.options.map((option, n) => (
                <Choice key={option.label} option={option} index={n} multi={multi} on={picked.includes(option.label)} disabled={off} onPick={() => pick(option.label)} />
              ))}
              <Other text={other} multi={multi} on={other.trim() !== "" && (multi || !picked.length)} disabled={off} onType={(text) => save(typeOther(questions, progress, text))} onEnter={proceed} send={oneTap} />
            </div>
          </div>
        );
      })}
      <div className="actions">
        {oneTap || !question ? null : (
          <button ref={submitButton} className="btn solid" disabled={!answered || off} onClick={proceed}>{next !== null ? "下一题" : "提交"}</button>
        )}
        <button className="btn quiet" disabled={off} onClick={() => store.deny(session, ask, SKIPPED)}>{many ? "全部跳过" : "跳过"}</button>
      </div>
    </article>
  );
}

/** 选项列表的最后一行：自己写。写了字就算选中；只有一题单选时没有“提交”，发送按钮在这一行右边（`send`）。 */
function Other({ text, multi, on, disabled, onType, onEnter, send }: { text: string; multi: boolean; on: boolean; disabled: boolean; onType: (text: string) => void; onEnter: () => void; send: boolean }) {
  return (
    <div className={`choice choice-other${on ? " on" : ""}`}>
      <label>
        <em><Icon name="edit" size={12} /></em>
        <textarea
          rows={1}
          placeholder="其他，自己写"
          disabled={disabled}
          value={text}
          onChange={(event) => onType(event.target.value)}
          onKeyDown={(event) => {
            // 和输入框一样：触屏上回车是换行，用按钮发；拼音还没选完的回车不算。
            if (isTouch || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onEnter();
          }}
        />
      </label>
      {send ? <button className="other-send" title="回答（回车）" aria-label="回答" disabled={disabled || !on} onClick={onEnter}><Icon name="up" size={14} /></button> : <Mark multi={multi} on={on} />}
    </div>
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

/**
 * 答完的提问在原位留下的记录，不并进“用了 N 个工具”：你说了话的是你的气泡，每题一行；跳过、没有回答的是一行灰字。
 * 点开看完整问题。还在等你回答时不画（卡片代表它）。哪种情况写什么见 `answers.ts`。
 */
export function AnsweredQuestion({ tool }: { tool: ToolItem }) {
  const record = questionRecord(tool);
  if (!record) return null;
  const { said, note, rows } = record;
  return (
    <Step
      icon={said ? null : record.status === "answered" ? "check" : "minus"}
      label={said ? said.map((row, i) => <Fragment key={i}><small>{row.title}</small><span className={row.blank ? "blank" : undefined}>{row.text}</span></Fragment>) : note}
      className={said ? "qa qa-said" : "qa"}
      anchor={tool.id}
    >
      <div className="body answered-body">
        {rows.map((row, i) => (
          <div key={i} className="answered-q">
            <h4>{row.title}</h4>
            <QuestionText text={row.question} />
            {row.answer !== undefined ? <p className="answered-a"><small>你答</small>{row.answer}</p> : null}
          </div>
        ))}
        {record.status === "answered" && !said && tool.result ? <pre className="output">{linkify(tool.result)}</pre> : null}
      </div>
    </Step>
  );
}
