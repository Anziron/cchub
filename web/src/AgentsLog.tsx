// 「设备」配置页的派活记录：按天分组的记录行（状态图标、标题、审查结果、细节、时间，点开看结论；讨论点开看各家原话）、
// 排队的活、按状态筛选。派活记录页、执行器详情的“最近的派活”、总览的“进行中和排队”共用。
import { useState } from "react";
import {
  clockText, costText, dayGroups, defaultChoice, durationText, expiryText, filterRecords, modeText, originText, recordFilters, reviewText, reviewTone,
  statusText, statusTone, taskTitle, whenText, type LogRecord, type QueueItem, type RecordFilter,
} from "./agents.ts";
import { Section, StatusIcon, Tag } from "./AgentsParts.tsx";
import { TalkBody } from "./AgentsTalk.tsx";
import { Markdown } from "./Markdown.tsx";
import type { Store } from "./store.ts";

function RecordRow({ store, r, open, onToggle, showAgent, fullTime }: { store: Store; r: LogRecord; open: boolean; onToggle: () => void; showAgent: boolean; fullTime: boolean }) {
  const review = reviewText(r.review);
  const meta = [showAgent ? r.agent : "", r.task_type || modeText(r.mode), durationText(r.duration_s), costText(r.cost_usd), originText(r.origin)].filter(Boolean);
  return (
    <li className={`ag-rec${open ? " open" : ""}`}>
      <button type="button" className="ag-rec-head" aria-expanded={open} onClick={onToggle}>
        <StatusIcon status={r.status} />
        <span className="ag-rec-main">
          <span className="ag-rec-title"><span>{taskTitle(r)}</span>{review ? <Tag tone={reviewTone(r.review)}>{review}</Tag> : null}</span>
          <span className="ag-rec-meta">
            <span className={`tone-${statusTone(r.status)}`}>{statusText(r.status)}</span>
            {meta.map((m) => <span key={m}>{m}</span>)}
          </span>
        </span>
        <time className="ag-rec-time" dateTime={r.at}>{fullTime ? whenText(r.at) : clockText(r.at) || whenText(r.at)}</time>
      </button>
      {open ? <RecordBody store={store} r={r} /> : null}
    </li>
  );
}

function RecordBody({ store, r }: { store: Store; r: LogRecord }) {
  const facts: [string, string][] = [
    ["执行器", r.agent],
    ["模型", defaultChoice(r.model ?? "")],
    ["强度", defaultChoice(r.effort ?? "")],
    ["模式", modeText(r.mode)],
    ["耗时", durationText(r.duration_s)],
    ["费用", costText(r.cost_usd)],
    ["项目", r.project ?? ""],
    ["来源", originText(r.origin)],
    ["开始", whenText(r.at)],
    ["讨论", r.talk ?? ""],
    ["编号", r.id],
  ];
  return (
    <div className="ag-rec-body">
      <dl className="ag-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {r.review_note ? <p className={`ag-review-note ${reviewTone(r.review)}`}><b>{reviewText(r.review) || "审查说明"}</b>{r.review_note}</p> : null}
      {r.talk ? <TalkBody store={store} record={{ ...r, talk: r.talk }} /> : (
        <>
          <h4>结论</h4>
          {r.summary ? <Markdown text={r.summary} /> : <p className="ag-none">没有结论（{r.status === "started" ? "还在进行中" : "没有记录"}）。</p>}
        </>
      )}
    </div>
  );
}

/** 派活记录：按天分组（今天、昨天、月-日），新的在前；一次只展开一条。 */
export function RecordList({ store, records, showAgent = true }: { store: Store; records: LogRecord[]; showAgent?: boolean }) {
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

/** 排队的活（设备离线时排着，回来后自动派）：标题、执行器和来源、作废时间。 */
export function QueueList({ items }: { items: QueueItem[] }) {
  return (
    <ul className="ag-queue">
      {items.map((q) => {
        const expiry = expiryText(q);
        return (
          <li key={q.id}>
            <StatusIcon status={q.expired ? "expired" : "queued"} />
            <span className="ag-rec-main">
              <span className="ag-rec-title"><span>{q.title || q.id}</span></span>
              <span className="ag-rec-meta">
                <span>{q.agent}</span>
                {q.mode ? <span>{modeText(q.mode)}</span> : null}
                {q.at ? <span>{whenText(q.at)} 排上</span> : null}
                {originText(q.origin) ? <span>{originText(q.origin)}</span> : null}
                <span className={q.online === false ? "tone-wait" : ""}>{q.online === false ? "设备离线，等它回来再派" : "设备在线，马上派"}</span>
              </span>
            </span>
            {expiry ? <Tag tone={q.expired ? "bad" : "wait"}>{expiry}</Tag> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** 派活记录页：按状态筛选，排队的活放最上面。 */
export function LogView({ store }: { store: Store }) {
  const { log, queue } = store.agents;
  const [filter, setFilter] = useState<RecordFilter>("all");
  const items = queue.data ?? [];
  const records = log.data ?? [];
  // 选的状态没有记录了（记录刷新后）就回到“全部”。
  const filters = recordFilters(records);
  const active = filters.some((f) => f.key === filter) ? filter : "all";
  const shown = filterRecords(records, active);
  return (
    <>
      {queue.error && !queue.loading ? <p className="ag-save bad">排队的活没读出来：{queue.error}</p> : null}
      {items.length && (active === "all" || active === "queued") ? (
        <Section title="排队中" aside="设备离线时排着的活，设备回来后自动派">
          <QueueList items={items} />
        </Section>
      ) : null}
      <Section title="记录" plain aside={log.data ? `最近 ${records.length} 条` : undefined}>
        {log.error && !log.loading ? <p className="ag-save bad">派活记录没读出来：{log.error}</p> : null}
        {records.length ? (
          <div className="ag-filters" role="radiogroup" aria-label="按状态筛选">
            {filters.map((f) => (
              <button type="button" key={f.key} role="radio" aria-checked={f.key === active} className={f.key === active ? "on" : undefined} onClick={() => setFilter(f.key)}>
                {f.label}<small>{f.count}</small>
              </button>
            ))}
          </div>
        ) : null}
        {shown.length ? <RecordList store={store} records={shown} /> : <p className="ag-none">{log.data ? (records.length ? "没有这类记录。" : "还没有派过活。") : log.loading ? "正在读取…" : ""}</p>}
      </Section>
    </>
  );
}
