import type { BotChat } from "./botStore.ts";
import { isMuted, openCards, preview, shortWhen } from "./bots.ts";
import { Icon } from "./Icon.tsx";
import type { Store } from "./store.ts";

/** 列表里的一个 bot：名字、最后一条、时间；等你批准的卡片数（醒目）或未读数；静音的带个图标。 */
function BotRow({ store, chat, now }: { store: Store; chat: BotChat; now: number }) {
  const last = preview(chat.lines, now);
  const open = openCards(chat.lines, now).length;
  const unread = store.bots.unread(chat);
  const muted = isMuted(chat.lines);
  const current = store.view === "bots" && store.bots.selected === chat.key;
  return (
    <button type="button" className={`row bot-row${current ? " current" : ""}`} title={chat.title} onClick={() => store.openBot(chat.key)}>
      <span className="name">
        <span className="title">
          <span>{chat.title}</span>
          {muted ? <Icon name="bellOff" size={12} className="bot-muted" /> : null}
        </span>
        <small>{last?.text ?? (chat.syncing || !chat.attached ? "正在读取…" : "还没有消息")}</small>
      </span>
      <span className="bot-row-side">
        {last ? <time>{shortWhen(last.at, now)}</time> : null}
        {open ? <span className="bot-badge wait" title={`${open} 张卡片等你批准`}>{open}</span> : unread ? <span className="bot-badge" title={`${unread} 条未读`}>{unread}</span> : null}
      </span>
    </button>
  );
}

/** bot 视图的会话栏：每个 bot 一行，最近有消息的在前，“系统”排最后。 */
export function BotList({ store }: { store: Store }) {
  const chats = store.bots.list();
  const now = Date.now();
  // bot 服务停了时每个 bot 都报不在运行（同一个心跳）。
  const down = chats.length > 0 && chats.every((chat) => !chat.running);
  return (
    <>
      <div className="side-head bot-side-head"><span>Bot</span></div>
      {down ? <p className="side-warn"><Icon name="alert" size={13} />bot 服务没在运行：你点的会先收下，恢复后处理</p> : null}
      <div className="side-scroll">
        {chats.map((chat) => <BotRow key={chat.key} store={store} chat={chat} now={now} />)}
        {!chats.length ? <p className="side-empty">{store.connection === "connected" ? "服务器上没有 bot。" : "正在连接服务器…"}</p> : null}
      </div>
    </>
  );
}
