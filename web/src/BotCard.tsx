import { Fragment } from "react";
import type { BotChat } from "./botStore.ts";
import { cardFace, clockText, pendingFor, pendingLocks, pendingStage, pendingText, type CardLine, type CardStateLine } from "./bots.ts";
import type { Store } from "./store.ts";

/** 跳到对话里最后一张编号为 `card` 的卡片（被取代的卡片上的“看新的建议”）。 */
function showCard(card: string): void {
  const all = document.querySelectorAll<HTMLElement>(`.bot-card[data-card="${CSS.escape(card)}"]`);
  const target = all[all.length - 1];
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("located");
  void target.offsetWidth;
  target.classList.add("located");
}

/**
 * 一张要你批准的卡片：标题、说明、全部字段（待批准清单的哈希覆盖的都要显示，你批准的就是你看到的）、
 * 剩多久、按钮和状态。同步中（显示的可能是旧的）、刚点过还没办完时按钮锁住；到期变灰。
 */
export function BotCard({ store, chat, card, state, seen, now }: {
  store: Store;
  chat: BotChat;
  card: CardLine;
  state?: CardStateLine;
  /** 画出来的最后一行，随按钮发给 bot。 */
  seen: number;
  now: number;
}) {
  const face = cardFace(card, state, now);
  const pending = pendingFor(chat.pending, (a) => a.kind === "card" && a.card === card.card);
  const stage = pending ? pendingStage(pending, chat.lines, chat.running, now) : undefined;
  const locked = chat.syncing || (stage !== undefined && pendingLocks(stage));
  const note = pending && stage ? pendingText(stage, pending) : "";
  return (
    <section className={`bot-card ${face.tone}${face.expired ? " expired" : ""}`} data-card={card.card}>
      <div className="bot-card-head">
        <span className="label">{face.label}</span>
        {face.expired && state ? <span className="remaining">已过期</span> : face.remaining ? <span className="remaining">{face.remaining}</span> : null}
        <time dateTime={new Date(card.at).toISOString()}>{clockText(card.at, now)}</time>
      </div>
      <h3>{card.title}</h3>
      {card.text ? <p className="bot-card-text">{card.text}</p> : null}
      {card.fields.length ? (
        <dl className="bot-fields">
          {card.fields.map(([name, value], i) => (
            <Fragment key={i}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {face.actions.length ? (
        <div className="actions">
          {face.actions.map(([action, label]) => (
            <button
              key={action}
              type="button"
              className={`btn ${action === "approve" ? "solid" : "ghost"}`}
              disabled={locked}
              onClick={() => store.bots.act(chat.key, { kind: "card", action, card: card.card, hash: card.hash, label }, seen)}
            >
              {label}
            </button>
          ))}
          {chat.syncing ? <span className="bot-card-hint">同步中，等一下再点</span> : null}
        </div>
      ) : null}
      {note ? <p className={`bot-pending ${stage}`}>{note}</p> : null}
      {state?.newCard ? <button type="button" className="link-btn bot-card-next" onClick={() => showCard(state.newCard!)}>看新的建议</button> : null}
    </section>
  );
}
