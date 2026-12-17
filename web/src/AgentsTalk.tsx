// 「设备」页派活记录里讨论（`cc-exec ask`）的原话：展开一条讨论记录时读整场讨论，显示那一轮的问题和各家完整回答
// （这一条的在最前）。用户 12-12 定：原话在设备页的记录里看，对话里是 Claude 的汇总。
import { useEffect, useState } from "react";
import { agentText, defaultChoice, durationText, statusText, statusTone, type LogRecord, type TalkAnswer } from "./agents.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { StatusIcon } from "./AgentsParts.tsx";
import { Markdown } from "./Markdown.tsx";
import { talkRound } from "./managed.ts";
import type { Store } from "./store.ts";

/** 问题太长时先只显示前几行。 */
const QUESTION_LINES = 6;

function Question({ text }: { text: string }) {
  const lines = text.trimEnd().split("\n");
  const [all, setAll] = useState(lines.length <= QUESTION_LINES);
  return (
    <div className="ag-talk-q">
      <pre>{all ? text.trimEnd() : lines.slice(0, QUESTION_LINES).join("\n")}</pre>
      {all ? null : <button type="button" className="link-btn" onClick={() => setAll(true)}>展开全文（共 {lines.length} 行）</button>}
    </div>
  );
}

function Answer({ a, mine }: { a: TalkAnswer; mine: boolean }) {
  const detail = [a.model ? a.model : defaultChoice(""), a.effort, durationText(a.duration_s)].filter(Boolean).join(" · ");
  return (
    <div className={`ag-talk-a${mine ? " mine" : ""}`}>
      <div className="ag-talk-who">
        <AgentIcon kind={a.agent} />
        <b>{agentText(a.agent)}</b>
        <small>{detail}</small>
        <StatusIcon status={a.status} />
        {a.status !== "done" ? <span className={`tone-${statusTone(a.status)}`}>{statusText(a.status)}</span> : null}
      </div>
      {a.text ? <Markdown text={a.text} /> : <p className="ag-none">{a.error ? `没有回答：${a.error}` : "没有回答。"}</p>}
    </div>
  );
}

/** 讨论记录展开后的原话：读整场讨论（每次展开读一次，追问后会有新的轮），显示这条所在的那一轮。 */
export function TalkBody({ store, record }: { store: Store; record: LogRecord & { talk: string } }) {
  const talks = store.agents;
  useEffect(() => { talks.loadTalk(record.talk); }, [talks, record.talk]);
  const state = talks.talk(record.talk);
  const talk = state.data;
  const round = talk ? talkRound(talk, record.id) : null;
  if (!talk) {
    return (
      <div className="ag-talk">
        {state.error ? <p className="ag-save bad">原话没读出来：{state.error}<button type="button" onClick={() => talks.loadTalk(record.talk)}>重试</button></p> : <p className="ag-none">正在读原话…</p>}
        {record.summary ? <><h4>回答开头</h4><Markdown text={record.summary} /></> : null}
      </div>
    );
  }
  if (!round) return <p className="ag-none">讨论 {record.talk} 里找不到这一条的回答。</p>;
  const mine = round.answers.filter((a) => a.record === record.id);
  const others = round.answers.filter((a) => a.record !== record.id);
  const waiting = round.agents.filter((key) => !round.answers.some((a) => a.agent === key));
  return (
    <div className="ag-talk">
      <h4>问题{talk.rounds.length > 1 ? `（第 ${round.round} 轮，共 ${talk.rounds.length} 轮）` : ""}</h4>
      <Question text={round.question} />
      <h4>各家原话</h4>
      {[...mine, ...others].map((a) => <Answer key={a.record} a={a} mine={a.record === record.id} />)}
      {waiting.length ? <p className="ag-none">{waiting.join("、")} 还在答。</p> : null}
      {state.error ? <p className="ag-save bad">刷新原话失败，显示的是上一次的：{state.error}</p> : null}
      <p className="ag-talk-foot">讨论编号 {talk.id}；对方只看得到 Claude 发过去的文字，看不到项目文件。</p>
    </div>
  );
}
