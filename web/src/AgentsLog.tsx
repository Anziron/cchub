// 「设备」配置页的派活记录（12-15 减负，用户定：一行一句、细节点开看、筛选是一个下拉框）：按天分组，每行状态图标、一句话、时间；
// 点开是结论在前（讨论是各家原话），再一行模型、强度、项目、耗时、花费，编号和来源灰字最后。
// 右上角能按智能体、按状态筛；总览里展开的排队活用 `QueueLines`。
import { useState } from "react";
import {
  agentText, clockText, costText, dayGroups, durationText, expiryText, filterRecords, modeText, originText, recordFilters, reviewText, reviewTone,
  whenText, type LogRecord, type QueueItem, type RecordFilter,
} from "./agents.ts";
import { isRunning, recordSentence, statsText } from "./agentsBrief.ts";
import { AgentFilter, FilterMenu, Section, StatusIcon } from "./AgentsParts.tsx";
import { TalkBody } from "./AgentsTalk.tsx";
import { Markdown } from "./Markdown.tsx";
import type { Store } from "./store.ts";

function RecordRow({ store, r, open, onToggle, showAgent, fullTime }: { store: Store; r: LogRecord; open: boolean; onToggle: () => void; showAgent: boolean; fullTime: boolean }) {
  const now = Date.now();
  // 开始了、3 小时没动静的不转圈（句子写“很久没动静”）。
  const status = r.status === "started" && !isRunning(r, now) ? "stale" : r.status;
  return (
    <li className={`ag-rec${open ? " open" : ""}`}>
      <button type="button" className="ag-rec-head" aria-expanded={open} onClick={onToggle}>
        <StatusIcon status={status} />
        <span className="ag-rec-line">{recordSentence(r, now, showAgent)}</span>
        <time className="ag-rec-time" dateTime={r.at}>{fullTime ? whenText(r.at) : clockText(r.at) || whenText(r.at)}</time>
      </button>
      {open ? <RecordBody store={store} r={r} /> : null}
    </li>
  );
}

/** 还没有结论时按状态说一句。 */
const NO_SUMMARY: Record<string, string> = { started: "还在做，做完这里是结论。", queued: "还没派出去，设备上线后派。", expired: "设备一直没上线，没派出去就作废了。", cancelled: "撤销了，没有派出去。" };

/** 点开一条：结论（讨论是各家原话）、审查说明，再一行做法和花费，编号和来源灰字最后。 */
function RecordBody({ store, r }: { store: Store; r: LogRecord }) {
  const facts = [
    agentText(r.agent),
    r.task_type || modeText(r.mode),
    r.model ? `模型 ${r.model}` : "",
    r.effort ? `强度 ${r.effort}` : "",
    r.project ? `项目 ${r.project}` : "",
    r.duration_s !== undefined ? `用时 ${durationText(r.duration_s)}` : "",
    costText(r.cost_usd),
  ].filter(Boolean);
  const meta = [`编号 ${r.id}`, originText(r.origin), `${whenText(r.at)} 开始`].filter(Boolean);
  return (
    <div className="ag-rec-body">
      {r.talk ? <TalkBody store={store} record={{ ...r, talk: r.talk }} /> : r.summary ? <Markdown text={r.summary} /> : <p className="ag-none">{NO_SUMMARY[r.status ?? ""] ?? "没有记下结论。"}</p>}
      {r.review_note ? <p className={`ag-review-note ${reviewTone(r.review)}`}><b>{reviewText(r.review) || "审查说明"}</b>{r.review_note}</p> : null}
      <p className="ag-rec-facts">{facts.join(" · ")}</p>
      <p className="ag-rec-meta">{meta.join(" · ")}</p>
    </div>
  );
}

/** 派活记录：按天分组（今天、昨天、月-日），新的在前；一次只展开一条。`showAgent` 为假时（只看一个智能体的）不写是谁。 */
function RecordList({ store, records, showAgent }: { store: Store; records: LogRecord[]; showAgent: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="ag-days">
      {dayGroups(records).map((g) => (
        <div key={g.label} className="ag-day">
          <div className="ag-day-label">{g.label}</div>
          <ul className="ag-recs">
            {g.records.map((r) => <RecordRow key={r.id} store={store} r={r} showAgent={showAgent} fullTime={g.label === "时间不明"} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />)}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** 排着等设备上线的活（总览“要你处理”里点开）：一行一个，标题、谁接，右边什么时候作废。 */
export function QueueLines({ items }: { items: QueueItem[] }) {
  return (
    <ul className="ag-lines">
      {items.map((q) => (
        <li key={q.id}>
          <StatusIcon status={q.expired ? "expired" : "queued"} />
          <span className="ag-rec-line">{q.title || q.id}<small>{agentText(q.agent)}</small></span>
          <span className="ag-rec-time">{expiryText(q)}</span>
        </li>
      ))}
    </ul>
  );
}

/** 派活记录页：右上角按智能体、按状态筛选（排着的活在记录里是“排队”）；只看一个智能体时标题带它近 30 天的成绩。 */
export function LogView({ store }: { store: Store }) {
  const { log, only, list } = store.agents;
  const [filter, setFilter] = useState<RecordFilter>("all");
  const all = log.data ?? [];
  const records = only ? all.filter((r) => r.agent === only) : all;
  const stats = list.data?.agents.find((a) => a.key === only)?.stats;
  // 选的状态没有记录了（记录刷新后）就回到“全部”。
  const filters = recordFilters(records);
  const active = filters.some((f) => f.key === filter) ? filter : "all";
  const shown = filterRecords(records, active);
  return (
    <Section title={log.data ? `最近 ${records.length} 条${stats ? ` · 近 30 天${statsText(stats)}` : ""}` : "派活记录"} plain aside={all.length ? (
      <>
        <AgentFilter store={store} page="log" keys={all.map((r) => r.agent)} />
        <FilterMenu label="按状态筛选" value={active} options={filters} onChange={setFilter} />
      </>
    ) : undefined}>
      {log.error && !log.loading ? <p className="ag-save bad">派活记录没读出来：{log.error}</p> : null}
      {shown.length ? <RecordList store={store} records={shown} showAgent={!only} /> : <p className="ag-none">{log.data ? (records.length ? "没有这类记录。" : "还没有派过活。") : log.loading ? "正在读取…" : ""}</p>}
    </Section>
  );
}
