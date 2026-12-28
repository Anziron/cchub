// 「设备」页点开一个智能体（用户 12-22 定，设计仓库 `plans/agent-tune.md`）：一页像一个角色。左边是头像区和五行（平时一行一句，
// 点开往下展开，一次只开一行），“模型和额度”是左边的第二层（AgentDetail.tsx）；调整它、问它、不要了改回来，都在右边它自己的对话里
// 说，页面上没有撤销、忘掉这类按钮。显示规则在 agentPage.ts，能做什么、记忆、调整的文字由服务器给。
// 正在添加的也是这一页：左边写装到哪一步，右边已经是它自己的对话；加完左边换成它的样子，右边不动。
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ModelLayer } from "./AgentDetail.tsx";
import { AgentIcon, agentTint } from "./AgentIcon.tsx";
import { addingRows, answering, ownChatId, ownChatLabel, pageRows, pageStatus, suggestions, type PageItem, type PageRow } from "./agentPage.ts";
import { addingFlag, agentName, agentPath, pinned, toPlace, type AddingItem, type AgentInfo } from "./agents.ts";
import { kindOf } from "./collab.ts";
import { RemoveMenu } from "./AgentsAdd.tsx";
import { isRunning, quotaBrief, quotaShort } from "./agentsBrief.ts";
import { PauseBanner } from "./AgentsManaged.tsx";
import { SaveNote, Switch } from "./AgentsParts.tsx";
import { ClaudeHead } from "./GroupMessage.tsx";
import { Icon } from "./Icon.tsx";
import { firstAsk } from "./model.ts";
import { ChatSwitch, SideChat } from "./Panes.tsx";
import { AGENT_SIDE_SIZING, Resizer } from "./Resizer.tsx";
import type { Session, Store } from "./store.ts";

// ---- 左边 ----

/** 头像、名字、擅长什么、现在怎样、模型和额度。停用的变灰；在干活（`live`）时头像外圈转。 */
function Hero({ store, agent, talking }: { store: Store; agent: AgentInfo; talking: boolean }) {
  const doing = store.agents.log.data?.find((r) => r.agent === agent.key && isRunning(r, Date.now()));
  const { text, live } = pageStatus(agent, { answering: talking, doing });
  const quota = quotaBrief(agent);
  const path = agentPath(agent.key, "enabled");
  return (
    <header className={`ag-hero${live ? " live" : ""}${agent.enabled ? "" : " off"}`} style={{ "--tint": agent.enabled ? agentTint(agent.exec) : undefined } as CSSProperties}>
      <span className="ag-face"><AgentIcon kind={agent.exec} size={32} /></span>
      <h2>{agentName(agent.exec)}</h2>
      {agent.about ? <p>擅长{agent.about}</p> : null}
      <small title={text}><i /><span>{text}</span></small>
      <button type="button" className="ag-runs" title={quota.text} onClick={() => store.agents.openLayer("model")}>
        <span>{pinned(agent, "model") || "模型由 Claude 自己选"}</span>
        <span className={quota.tone === "ok" || quota.tone === "muted" ? undefined : `tone-${quota.tone}`}>{quotaShort(agent)}</span>
      </button>
      <div className="ag-corner">
        <Switch on={agent.enabled} label={agent.enabled ? "启用" : "已停用"} disabled={store.agents.saveState(path).saving} onChange={(on) => store.agents.set(path, on)} />
        <RemoveMenu store={store} agent={agent} />
      </div>
      <SaveNote store={store} path={path} />
    </header>
  );
}

/** 这几条比上一次多了新的（对话里刚改到它）就亮一下：返回亮过几次，第一次打开不算。 */
function useLit(texts: string[]): number {
  const all = texts.join("\n");
  const [seen, setSeen] = useState({ all, times: 0 });
  if (seen.all !== all) {
    const before = seen.all.split("\n");
    setSeen({ all, times: seen.times + (texts.every((t) => before.includes(t)) ? 0 : 1) });
  }
  return seen.times;
}

const Item = ({ text, note }: PageItem) => <>{text}{note ? <small>{note}</small> : null}</>;

/** 一类事一行，点开往下展开。第一行的字不随开合变、间距都用内边距，不然展开时会闪、会弹一下（`scripts/fold-check.mjs` 量）。 */
function Row({ row: { icon, label, first, none, more, count }, children }: { row: PageRow; children?: ReactNode }) {
  const lit = useLit((count && !none ? [first, ...more] : more).map((x) => x.text));
  const opens = more.length > 0 || !!children;
  return (
    <details name="ag-folds" className={`ag-fold${opens ? "" : " still"}`}>
      <summary tabIndex={opens ? undefined : -1}>
        <Icon name={icon} size={14} /><b>{label}</b>
        <em key={lit} className={`${none ? "none" : ""}${lit ? " lit" : ""}`} title={none ? undefined : first.text}><Item {...first} /></em>
        {opens ? <small>{count && more.length ? <span>还有 {more.length} 条</span> : null}<Icon name="down" size={12} /></small> : null}
      </summary>
      <ul>{more.map((x) => <li key={x.text}><Item {...x} /></li>)}{children ? <li>{children}</li> : null}</ul>
    </details>
  );
}

function Role({ store, agent, talking }: { store: Store; agent: AgentInfo; talking: boolean }) {
  return (
    <>
      <Hero store={store} agent={agent} talking={talking} />
      <PauseBanner store={store} agent={agent} />
      <section className="ag-folds">
        {pageRows(agent).map((row) => (
          <Row key={row.label} row={row}>
            {row.label === "调整" && !row.none ? <button type="button" onClick={() => store.agents.select("changes", agent.key)}>看历史记录</button> : null}
          </Row>
        ))}
      </section>
      {agent.can ? null : <p className="ag-none">服务器上的 cc-agents 版本较旧，升级后这里能看到它怎么干活，也能直接和它说话。</p>}
    </>
  );
}

/** 正在添加：加到哪、走到哪一步。装和检查时头像外圈在转，等你登录时停着。 */
function Adding({ item }: { item: AddingItem }) {
  return (
    <>
      <header className={`ag-hero${item.step === "login" || addingFlag(item).stale ? "" : " live"}`} style={{ "--tint": agentTint(item.key) } as CSSProperties}>
        <span className="ag-face"><AgentIcon kind={item.key} size={32} /></span>
        <h2>{item.shown}</h2>
        <p>正在{toPlace(item.key.split("/")[0]!)}</p>
      </header>
      <section className="ag-folds">{addingRows(item.step).map((row) => <Row key={row.label} row={row} />)}</section>
    </>
  );
}

// ---- 右边：它的专属对话 ----

/** `chat` 是正看着的那个；没有就是还没说过话，或点了“新开一个”。左边缘能拖宽窄，右上角新开、翻以前的（12-26 用户要的，同侧边对话）。 */
function OwnChat({ store, id, agent, adding, chat }: { store: Store; id: string; agent?: AgentInfo; adding?: AddingItem; chat?: Session }) {
  const name = adding?.shown ?? agentName(kindOf(id));
  // 还没说过话：先用一个空会话占着，发出第一句才真的开（草稿也记在它名下）。
  const [blank] = useState(() => store.blankSession(ownChatId(id, 0)));
  const session = chat ?? blank;
  // 有卡片等你点时先看卡片：建议句看不见，位置留着，输入框不跳。
  const waiting = !session.syncing && !!firstAsk(session.thread);
  // 正在添加的：叫你登录的卡片一出来，左边走到哪一步马上跟着换，不等下一次重读。
  useEffect(() => { if (waiting && adding) store.agents.refreshList(); }, [store, waiting, !!adding]);
  return (
    <aside className="ag-side" aria-label={`和 ${name} 对话`} data-chat-session={session.id}>
      <Resizer sizing={AGENT_SIDE_SIZING} target="parent" label="调整对话宽度" />
      <header>
        <b>和 {name} 对话</b><small title={chat?.title}>{chat ? ownChatLabel(chat) : null}</small>
        <ChatSwitch store={store} what="对话" chats={store.ownChats(id)} current={chat} label={ownChatLabel} busy={adding ? "正在添加它，先在这个对话里说完" : undefined} onPick={(pick) => store.pickOwnChat(id, pick)} />
      </header>
      <SideChat key={session.id} store={store} session={session} hint={agent ? `问 ${name}，或者说想怎么调整它…` : "有话直接说…"}
        start={chat ? undefined : { key: blank.id, send: (text, images) => { store.openOwnChat(id, text, images); } }}
        intro={<div className="ag-intro"><ClaudeHead /><p>{agent ? "想怎么调整它，直接跟我说；不想要了，说一声就改回来。想问它事情，也可以直接在这里问。" : "正在添加它：想接着装、不装了，都直接跟我说。"}</p></div>}
        tips={<div className={`ag-tips${waiting ? " away" : ""}`}>{suggestions(agent ?? null, session.thread.phase === "idle").map((s) => <button key={s} type="button" onClick={() => store.tellAgent(id, s)}>{s}</button>)}</div>} />
      <small className="ag-side-foot">{agent ? `提问由 ${name} 回答，调整由 Claude 来改；` : "由 Claude 来装，你只管登录；"}<span>不进会话列表。</span></small>
    </aside>
  );
}

/** `id` 是它的键；`agent` 是登记好的，`adding` 是还在添加的，两个只有一个。 */
export function AgentPage({ store, id, agent, adding }: { store: Store; id: string; agent?: AgentInfo; adding?: AddingItem }) {
  const chat = store.ownChat(id);
  const talking = !!chat?.running && !chat.syncing && answering(chat.thread);
  useEffect(() => { if (chat) store.viewOwnChat(chat); }, [store, chat]);
  // 它开始答、答完了，派活记录里的“正在做”跟着变。
  useEffect(() => store.agents.readLog(), [store, talking]);
  return (
    <div className="ag-page">
      <div className="ag-scroll">
        <div className="ag-column">
          {adding ? <Adding item={adding} /> : !agent ? null : store.agents.layer === "model" ? <ModelLayer store={store} agent={agent} /> : <Role store={store} agent={agent} talking={talking} />}
        </div>
      </div>
      {adding || agent?.can ? <OwnChat store={store} id={id} agent={agent} adding={adding} chat={chat} /> : null}
    </div>
  );
}
