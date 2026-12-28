//! 桌面端的连接逻辑，放在 Rust 进程里，窗口关闭后也能维持连接和通知。
//! 不依赖 Tauri，所以 Linux 上也能测试。

#![forbid(unsafe_code)]

mod approvals;
mod attention;
mod bot_alerts;
mod cache;
mod links;
mod subs;

pub use attention::{Alert, AlertKind};
pub use cache::{Cache, Opened, Record, ServerCache};
pub use links::is_web_url;

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::time::Duration;

use cchub_protocol::{
    is_user_message, with_deflate_query, with_version_query, BotInfo, ClientMsg, ConnectionState,
    Frame, FrameDecoder, Outbox, ServerMsg, SessionInfo, UiEvent, PROTOCOL_VERSION,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use subs::Subs;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::{connect_async, tungstenite::Message};

const IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_BACKOFF: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct HubClient {
    tx: mpsc::UnboundedSender<ClientMsg>,
}

impl HubClient {
    /// 返回句柄和要交给运行时执行的连接循环。循环一直运行到所有句柄都被丢弃。
    /// `cache` 是本机缓存（见 `cache.rs`）；为空时每次打开会话都从头下载。
    pub fn new(
        url: String,
        backoff: Duration,
        cache: Option<Cache>,
        on_event: impl Fn(UiEvent) + Send + Sync + 'static,
        on_attention: impl Fn(&str, &Alert) + Send + Sync + 'static,
    ) -> (Self, impl Future<Output = ()> + Send) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Self { tx },
            run(url, backoff, None, cache, rx, on_event, on_attention),
        )
    }

    /// 界面可能不在时用：定时取会话列表，自己订阅运行中的会话和所有 bot 对话，这样别处新开的会话、
    /// bot 发来的卡片也能发通知。
    /// `hubd` 不主动推送列表，所以只能取。这些事件不进界面，只用来提醒，也写进本机缓存；
    /// 界面之后自己订阅时从缓存（没有缓存就从头）重放，不会显示两遍。
    pub fn watching(
        url: String,
        backoff: Duration,
        interval: Duration,
        cache: Option<Cache>,
        on_event: impl Fn(UiEvent) + Send + Sync + 'static,
        on_attention: impl Fn(&str, &Alert) + Send + Sync + 'static,
    ) -> (Self, impl Future<Output = ()> + Send) {
        let (tx, rx) = mpsc::unbounded_channel();
        let watch = Some(interval);
        (
            Self { tx },
            run(url, backoff, watch, cache, rx, on_event, on_attention),
        )
    }

    pub fn send(&self, msg: ClientMsg) -> Result<(), String> {
        self.tx.send(msg).map_err(|_| "连接已关闭".to_string())
    }
}

enum Ended {
    Lost,
    Closed,
    /// 协议版本不一致：等最长的退避时间再试，期间服务器可能已经升级。
    Mismatch,
}

async fn run(
    url: String,
    initial_backoff: Duration,
    watch: Option<Duration>,
    cache: Option<Cache>,
    mut rx: mpsc::UnboundedReceiver<ClientMsg>,
    on_event: impl Fn(UiEvent),
    on_attention: impl Fn(&str, &Alert),
) {
    let mut state = State {
        watch,
        // 缓存按用户填的地址分目录，不含下面加的查询参数。
        subs: Subs::new(cache.map(|cache| cache.server(&url))),
        ..State::default()
    };
    let mut backoff = initial_backoff;
    // 要求压缩：长会话回放时传输量约为原来的四分之一。带上协议版本，`hubd` 据此拒绝旧客户端。
    let url = with_version_query(&with_deflate_query(&url));

    loop {
        on_event(UiEvent::Connection {
            state: ConnectionState::Connecting,
        });
        // 建连和握手可能要很久（断网时等到超时），期间照样处理界面的消息：订阅马上从本机缓存显示。
        let attempt = async {
            let (mut socket, _) = connect_async(url.as_str()).await.map_err(|_| Ended::Lost)?;
            handshake(&mut socket, &on_event).await?;
            Ok::<_, Ended>(socket)
        };
        tokio::pin!(attempt);
        let outcome = loop {
            tokio::select! {
                outcome = &mut attempt => break outcome,
                msg = rx.recv() => match msg {
                    Some(msg) => state.queue(msg, &on_event, &on_attention),
                    None => return,
                },
            }
        };
        let ended = match outcome {
            Ok(socket) => {
                backoff = initial_backoff;
                on_event(UiEvent::Connection {
                    state: ConnectionState::Connected,
                });
                connected(socket, &mut rx, &mut state, &on_event, &on_attention).await
            }
            Err(ended) => ended,
        };
        // 断线时可能还有半批没落盘。
        state.subs.flush();
        match ended {
            Ended::Closed => return,
            Ended::Mismatch => backoff = MAX_BACKOFF,
            Ended::Lost => {}
        }
        on_event(UiEvent::Connection {
            state: ConnectionState::Disconnected,
        });

        // 断线期间用户发的消息先留着，重连后再发；订阅照样马上处理。
        let wait = tokio::time::sleep(backoff);
        tokio::pin!(wait);
        loop {
            tokio::select! {
                _ = &mut wait => break,
                msg = rx.recv() => match msg {
                    Some(msg) => state.queue(msg, &on_event, &on_attention),
                    None => return,
                },
            }
        }
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
}

/// 等 `hubd` 的第一帧。新版第一帧是 `Hello`；旧版不发，先到的是心跳或别的消息。
async fn handshake<S>(socket: &mut S, on_event: &impl Fn(UiEvent)) -> Result<(), Ended>
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let mismatch = |server| {
        on_event(UiEvent::Version {
            server,
            client: PROTOCOL_VERSION,
        });
        Ended::Mismatch
    };
    let first = tokio::time::timeout(IDLE_TIMEOUT, socket.next()).await;
    let Ok(Some(Ok(message))) = first else {
        return Err(Ended::Lost);
    };
    let Message::Text(text) = message else {
        return Err(mismatch(None));
    };
    let Ok(frame) = serde_json::from_str::<Frame>(text.as_str()) else {
        return Err(mismatch(None));
    };
    match frame.msg {
        ServerMsg::Hello {
            protocol_version, ..
        } if protocol_version == PROTOCOL_VERSION => Ok(()),
        ServerMsg::Hello {
            protocol_version, ..
        } => Err(mismatch(Some(protocol_version))),
        // 更新的 `hubd` 拒绝了这个客户端，原因在消息里（“客户端版本过旧”）。
        ServerMsg::Error { message } => {
            on_event(UiEvent::Error {
                session: None,
                message,
            });
            Err(Ended::Mismatch)
        }
        _ => Err(mismatch(None)),
    }
}

async fn connected<S>(
    mut socket: S,
    rx: &mut mpsc::UnboundedReceiver<ClientMsg>,
    state: &mut State,
    on_event: &impl Fn(UiEvent),
    on_attention: &impl Fn(&str, &Alert),
) -> Ended
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + SinkExt<Message>
        + Unpin,
{
    for attach in state.subs.reattach_all() {
        if send(&mut socket, &attach).await.is_err() {
            return Ended::Lost;
        }
    }
    state.approvals.reconnected();
    state.note_exec();
    // 上一条连接上发出、没收到回执的输入：按原 id 补发，`hubd` 去重，写过的只回执。
    let unacked: Vec<ClientMsg> = state.outbox.unacked().cloned().collect();
    for msg in &unacked {
        if send(&mut socket, msg).await.is_err() {
            return Ended::Lost;
        }
    }
    while !state.pending.is_empty() {
        let msg = state.pending[0].clone();
        if state.deliver(&mut socket, msg).await.is_err() {
            return Ended::Lost;
        }
        state.pending.remove(0);
    }

    let mut ticker = state.watch.map(|period| {
        let mut ticker = tokio::time::interval(period);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker
    });
    // 服务器上的智能体等你批准：见过派活、讨论时定时读（`approvals.rs`）。
    let mut approvals_tick = tokio::time::interval(approvals::TICK);
    approvals_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // 按截止时间算，不能每轮重新计时：定时发送的消息会让断线一直检测不出来。
    let mut deadline = Instant::now() + IDLE_TIMEOUT;
    // 压缩上下文跟着连接走，重连后必须换新的。
    let mut decoder = FrameDecoder::new();

    loop {
        tokio::select! {
            _ = async { ticker.as_mut().expect("前置条件已检查").tick().await }, if ticker.is_some() => {
                if send(&mut socket, &ClientMsg::List).await.is_err() {
                    return Ended::Lost;
                }
            }
            _ = approvals_tick.tick() => {
                if state.approvals.due(std::time::Instant::now())
                    && send(&mut socket, &approvals::request()).await.is_err()
                {
                    return Ended::Lost;
                }
            }
            msg = rx.recv() => {
                let Some(msg) = msg else { return Ended::Closed };
                let accepted = state.accept(msg, on_event, on_attention);
                state.note_exec();
                let Some(msg) = accepted else { continue };
                if state.deliver(&mut socket, msg.clone()).await.is_err() {
                    state.hold_back(msg);
                    return Ended::Lost;
                }
            }
            // hubd 约 15 秒发一次心跳，这么久没有任何数据就当断线。
            incoming = tokio::time::timeout_at(deadline, socket.next()) => {
                let Ok(Some(Ok(message))) = incoming else { return Ended::Lost };
                deadline = Instant::now() + IDLE_TIMEOUT;
                let texts = match message {
                    Message::Text(text) => vec![text.to_string()],
                    Message::Binary(bytes) => match decoder.decode(&bytes) {
                        Ok(texts) => texts,
                        // 解不开说明压缩上下文已经错位，后面的批次也解不对：断开重连，从已收到的位置续订。
                        Err(_) => return Ended::Lost,
                    },
                    _ => continue,
                };
                for text in texts {
                    let Ok(frame) = serde_json::from_str::<Frame>(&text) else { continue };
                    for msg in state.on_frame(frame, on_event, on_attention) {
                        if send(&mut socket, &msg).await.is_err() {
                            state.hold_back(msg);
                            return Ended::Lost;
                        }
                        state.outbox.sent(&msg);
                    }
                }
                // 这一批里要缓存的事件一起落盘。
                state.subs.flush();
                state.note_exec();
            }
        }
    }
}

#[derive(Default)]
struct State {
    /// 每个会话的订阅：接收位置、提醒、本机缓存（见 `subs.rs`）。
    subs: Subs,
    /// 断线期间的消息，重连后再发。
    pending: Vec<ClientMsg>,
    /// 已经发出、还没收到回执的输入，重连后补发。
    outbox: Outbox,
    offline: HashSet<String>,
    /// 设备离线期间的用户消息，恢复后再发。
    held: Vec<ClientMsg>,
    /// 取会话列表的间隔，`None` 表示订阅全由界面决定。
    watch: Option<Duration>,
    /// 服务器上的智能体等你批准：什么时候读、弹哪些（`approvals.rs`）。
    approvals: approvals::Approvals,
}

impl State {
    /// 会话事件里见到了派活、讨论：从现在起去读待批准（`approvals.rs`）。
    fn note_exec(&mut self) {
        let (live, running) = self.subs.take_exec();
        let now = std::time::Instant::now();
        if live {
            self.approvals.saw_exec(now);
        }
        if running {
            self.approvals.running(now, true);
        }
    }

    /// 界面发来的消息先经过这里：订阅（窗口重建、刷新后界面从头要）在这里建好，有缓存就先交给界面，
    /// 换成从缓存末尾续订的消息；要的图本机缓存里有就直接回界面，不用发（返回 `None`）。
    /// 重连和缺口补齐不经过这里，用的是已收到的位置。
    fn accept(
        &mut self,
        msg: ClientMsg,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> Option<ClientMsg> {
        match msg {
            ClientMsg::Attach { session, after } => {
                Some(
                    self.subs
                        .subscribe(&session, after, false, on_event, on_attention),
                )
            }
            ClientMsg::Images { session, seq } => match self.subs.cached_images(&session, seq) {
                Some(images) => {
                    on_event(UiEvent::Images {
                        session,
                        seq,
                        images,
                        error: None,
                    });
                    None
                }
                None => Some(ClientMsg::Images { session, seq }),
            },
            msg => Some(msg),
        }
    }

    /// 没连上时界面发来的消息：订阅照样建（先显示缓存），其他的留到连上再发。
    fn queue(
        &mut self,
        msg: ClientMsg,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) {
        if let Some(msg) = self.accept(msg, on_event, on_attention) {
            self.hold_back(msg);
        }
    }

    /// 没发出去的消息留到重连后再发。订阅不用留：重连时每个会话都会从已收到的位置重新订阅。
    fn hold_back(&mut self, msg: ClientMsg) {
        if !matches!(msg, ClientMsg::Attach { .. }) {
            self.pending.push(msg);
        }
    }

    async fn deliver<S: SinkExt<Message> + Unpin>(
        &mut self,
        socket: &mut S,
        msg: ClientMsg,
    ) -> Result<(), ()> {
        if let ClientMsg::Input { session, line, .. } = &msg {
            if self.offline.contains(session) && is_user_message(line) {
                self.held.push(msg);
                return Ok(());
            }
        }
        send(socket, &msg).await?;
        self.outbox.sent(&msg);
        Ok(())
    }

    /// 返回要发回服务器的消息。
    fn on_frame(
        &mut self,
        frame: Frame,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> Vec<ClientMsg> {
        let session = frame.session;
        match frame.msg {
            ServerMsg::Status { running } => {
                if let Some(session) = session {
                    on_event(UiEvent::Status { session, running });
                }
                Vec::new()
            }
            ServerMsg::Device { online } => {
                let Some(session) = session else {
                    return Vec::new();
                };
                on_event(UiEvent::Device {
                    session: session.clone(),
                    online,
                });
                if !online {
                    self.offline.insert(session);
                    return Vec::new();
                }
                self.offline.remove(&session);
                let (ready, held) = std::mem::take(&mut self.held).into_iter().partition(
                    |msg| matches!(msg, ClientMsg::Input { session: id, .. } if *id == session),
                );
                self.held = held;
                ready
            }
            ServerMsg::Sessions {
                sessions,
                mem_available_mb,
                bots,
                features,
            } => {
                self.subs.listed(&sessions, bots.as_deref());
                self.approvals
                    .running(std::time::Instant::now(), self.subs.running_exec());
                let attach = self.watch_listed(&sessions, bots.as_deref(), on_event, on_attention);
                on_event(UiEvent::Sessions {
                    sessions,
                    mem_available_mb,
                    bots,
                    features,
                });
                attach
            }
            ServerMsg::Browse {
                device,
                path,
                parent,
                entries,
                error,
            } => {
                on_event(UiEvent::Browse {
                    device,
                    path,
                    parent,
                    entries,
                    error,
                });
                Vec::new()
            }
            ServerMsg::Mounted {
                device,
                path,
                cwd,
                error,
            } => {
                on_event(UiEvent::Mounted {
                    device,
                    path,
                    cwd,
                    error,
                });
                Vec::new()
            }
            ServerMsg::TaskOutput { path, text, error } => {
                on_event(UiEvent::TaskOutput { path, text, error });
                Vec::new()
            }
            ServerMsg::Usage { stats, error } => {
                on_event(UiEvent::Usage { stats, error });
                Vec::new()
            }
            ServerMsg::Agents { op, json, error } => {
                // 待批准不管是自己读的还是界面读的，都看一遍有没有要弹的。
                if op == approvals::OP {
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_or(0, |since| since.as_secs());
                    for (key, mut alert) in
                        self.approvals.reply(json.as_deref(), error.as_deref(), now)
                    {
                        alert.title = self.subs.title(alert.open.as_deref().unwrap_or_default());
                        on_attention(&key, &alert);
                    }
                }
                on_event(UiEvent::Agents { op, json, error });
                Vec::new()
            }
            ServerMsg::Devices { devices, error } => {
                on_event(UiEvent::Devices { devices, error });
                Vec::new()
            }
            ServerMsg::HostLoad { load, error } => {
                on_event(UiEvent::HostLoad { load, error });
                Vec::new()
            }
            ServerMsg::Images { seq, images, error } => {
                if let Some(session) = session {
                    // 存进本机缓存，下次（含重启后）不用再问 hubd。
                    if error.is_none() {
                        self.subs.keep_images(&session, seq, &images);
                    }
                    on_event(UiEvent::Images {
                        session,
                        seq,
                        images,
                        error,
                    });
                }
                Vec::new()
            }
            ServerMsg::Error { message } => {
                // 旧 hubd 不认 `Agents`（自己读待批准时会碰到）：这条连接上不再读。
                if session.is_none() && message.contains("unknown variant `agents`") {
                    self.approvals.unsupported();
                }
                if session
                    .as_deref()
                    .is_some_and(|id| self.subs.swallow_error(id))
                {
                    return Vec::new();
                }
                on_event(UiEvent::Error { session, message });
                Vec::new()
            }
            ServerMsg::Ack { id, error } => {
                if let Some(session) = session {
                    self.outbox.ack(&session, &id);
                    on_event(UiEvent::Ack { session, id, error });
                }
                Vec::new()
            }
            // 握手时已经处理过。
            ServerMsg::Hello { .. } => Vec::new(),
            ServerMsg::Attached { live, origin } => {
                let Some(id) = session else {
                    return Vec::new();
                };
                self.subs
                    .attached(&id, live, origin, on_event, on_attention)
            }
            // `Event` 和 `Skipped`。
            msg => {
                let Some(id) = session else {
                    return Vec::new();
                };
                self.subs.stream(&id, msg, on_event, on_attention)
            }
        }
    }

    /// 运行中的会话和所有 bot 对话，还没人订阅的，返回要发的订阅消息。bot 不看它的服务在不在跑：
    /// 卡片、提醒随时会来，服务停着时订上，恢复后发的照样能弹。
    fn watch_listed(
        &mut self,
        sessions: &[SessionInfo],
        bots: Option<&[BotInfo]>,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> Vec<ClientMsg> {
        if self.watch.is_none() {
            return Vec::new();
        }
        let running = sessions.iter().filter(|s| s.running).map(|s| s.id.as_str());
        let bots = bots.unwrap_or_default().iter().map(|b| b.id.as_str());
        let mut attach = Vec::new();
        for key in running.chain(bots) {
            if !self.subs.contains(key) {
                attach.push(self.subs.subscribe(key, 0, true, on_event, on_attention));
            }
        }
        attach
    }
}

/// 提醒（[`Alert`]）去重：窗口重建、重启后事件会重放（从本机缓存或从头），靠水位保证每条只通知一次。
#[derive(Default, Serialize, Deserialize)]
pub struct Notifier {
    marks: HashMap<String, u64>,
}

impl Notifier {
    /// 会话 `session` 偏移 `seq` 处的提醒该不该弹。水位变了就要由调用方保存。
    /// 请示的提醒键是 `!approval:<编号>`（`approvals.rs`），一条一个，只留最近的 [`approvals::MARKS_KEPT`] 条。
    pub fn observe(&mut self, session: &str, seq: u64) -> bool {
        if self.marks.get(session).is_some_and(|mark| seq < *mark) {
            return false;
        }
        self.marks.insert(session.to_string(), seq + 1);
        if session.starts_with(approvals::KEY_PREFIX) {
            self.prune_requests();
        }
        true
    }

    /// 请示的记录多了就删最早的（编号按时间排）；会话的水位不动。
    fn prune_requests(&mut self) {
        let mut keys: Vec<String> = self
            .marks
            .keys()
            .filter(|key| key.starts_with(approvals::KEY_PREFIX))
            .cloned()
            .collect();
        if keys.len() <= approvals::MARKS_KEPT {
            return;
        }
        keys.sort();
        for key in &keys[..keys.len() - approvals::MARKS_KEPT] {
            self.marks.remove(key);
        }
    }
}

async fn send<S: SinkExt<Message> + Unpin>(socket: &mut S, msg: &ClientMsg) -> Result<(), ()> {
    let text = serde_json::to_string(msg).map_err(|_| ())?;
    socket
        .send(Message::Text(text.into()))
        .await
        .map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cchub_protocol::EventClass;
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_async;

    fn event(seq: u64, next: u64, payload: &str) -> String {
        framed(seq, next, EventClass::Durable, payload)
    }

    fn framed(seq: u64, next: u64, class: EventClass, payload: &str) -> String {
        frame(ServerMsg::Event {
            seq,
            next,
            class,
            payload: payload.into(),
        })
    }

    fn frame(msg: ServerMsg) -> String {
        serde_json::to_string(&Frame {
            session: Some("s1".into()),
            msg,
        })
        .unwrap()
    }

    /// 协议 1 的 `hubd` 每次订阅都先回这条，再发事件。
    fn attached(live: u64, origin: Option<&str>) -> Message {
        let origin = origin.map(str::to_string);
        Message::Text(frame(ServerMsg::Attached { live, origin }).into())
    }

    fn hello() -> String {
        serde_json::to_string(&Frame {
            session: None,
            msg: ServerMsg::Hello {
                version: "test".into(),
                protocol_version: PROTOCOL_VERSION,
            },
        })
        .unwrap()
    }

    /// 接受连接并像新版 `hubd` 一样先发 `Hello`。
    async fn accept_hub(
        listener: &TcpListener,
    ) -> tokio_tungstenite::WebSocketStream<tokio::net::TcpStream> {
        let (stream, _) = listener.accept().await.unwrap();
        let mut server = accept_async(stream).await.unwrap();
        server.send(Message::Text(hello().into())).await.unwrap();
        server
    }

    async fn next_client_msg<S>(socket: &mut S) -> ClientMsg
    where
        S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
    {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    #[test]
    fn notifier_fires_once_per_event_even_after_replay() {
        let mut notifier = Notifier::default();
        assert!(notifier.observe("s", 10));
        assert!(!notifier.observe("s", 10));
        assert!(notifier.observe("s", 20));
        assert!(!notifier.observe("s", 10));
        assert!(notifier.observe("other", 10));

        let saved = serde_json::to_string(&notifier).unwrap();
        let mut restored: Notifier = serde_json::from_str(&saved).unwrap();
        assert!(!restored.observe("s", 20));
    }

    #[tokio::test]
    async fn attach_from_zero_replays_for_a_rebuilt_window() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        let attach = ClientMsg::Attach {
            session: "s1".into(),
            after: 0,
        };
        client.send(attach.clone()).unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;

        let mut next_payload = async || loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Event { payload, .. } = received.await.unwrap().unwrap() {
                return payload;
            }
        };
        let first = Message::Text(event(0, 5, "first").into());
        server.send(attached(5, None)).await.unwrap();
        server.send(first.clone()).await.unwrap();
        assert_eq!(next_payload().await, "first");

        // 窗口重建：再次从 0 订阅，同一条事件不能被当成重复丢掉。
        client.send(attach).unwrap();
        next_client_msg(&mut server).await;
        server.send(attached(5, None)).await.unwrap();
        server.send(first).await.unwrap();
        assert_eq!(next_payload().await, "first");
    }

    /// 测试用的缓存目录，结束时删掉。
    struct CacheDir(std::path::PathBuf);

    impl CacheDir {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("cchub-client-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            Self(dir)
        }

        /// 缓存里放两条 s1 的事件：0..5 first，5..9 second，日志身份 o1。
        fn with_two_events(name: &str, url: &str) -> Self {
            let dir = Self::new(name);
            let cache = Cache::new(dir.0.clone()).server(url);
            cache.create("s1", "o1");
            cache.push("s1", 0, 5, EventClass::Durable, "first");
            cache.push("s1", 5, 9, EventClass::Durable, "second");
            cache.flush();
            dir
        }
    }

    impl Drop for CacheDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 断网、线路差时一直连不上：界面要打开的会话照样马上从本机缓存显示，不等连接。
    #[tokio::test]
    async fn cached_session_shows_while_still_connecting() {
        // 只监听不接受：客户端卡在握手上。
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let dir = CacheDir::with_two_events("connecting", &url);
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            Some(Cache::new(dir.0.clone())),
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut shown = Vec::new();
        while shown.len() < 2 {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            match received.await.unwrap().unwrap() {
                UiEvent::Event { payload, .. } => shown.push(payload),
                UiEvent::Connection {
                    state: ConnectionState::Connected,
                } => panic!("不该连上"),
                _ => {}
            }
        }
        assert_eq!(shown, ["first", "second"]);
        drop(listener);
    }

    /// 有缓存：从缓存末尾续订，补来的新事件追加进缓存，下次打开就有。
    #[tokio::test]
    async fn cache_hit_resumes_after_the_cached_end_and_keeps_new_events() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let dir = CacheDir::with_two_events("hit", &url);
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url.clone(),
            Duration::from_millis(10),
            Some(Cache::new(dir.0.clone())),
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        let resume = ClientMsg::Attach {
            session: "s1".into(),
            after: 9,
        };
        assert_eq!(next_client_msg(&mut server).await, resume);
        server.send(attached(12, Some("o1"))).await.unwrap();
        let third = Message::Text(event(9, 12, "third").into());
        server.send(third).await.unwrap();

        let mut shown = Vec::new();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            match received.await.unwrap().unwrap() {
                UiEvent::Event { payload, .. } => shown.push(payload),
                UiEvent::Synced { .. } => break,
                _ => {}
            }
        }
        assert_eq!(shown, ["first", "second", "third"]);

        // 再来一条消息：处理到它时，上一批已经落盘。
        let status = frame(ServerMsg::Status { running: true });
        server.send(Message::Text(status.into())).await.unwrap();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Status { .. } = received.await.unwrap().unwrap() {
                break;
            }
        }
        let cache = Cache::new(dir.0.clone()).server(&url);
        let opened = cache.open("s1").unwrap();
        let mut rows = Vec::new();
        cache.replay("s1", &opened, |r| rows.push(r.payload.to_string()));
        assert_eq!(rows, ["first", "second", "third"]);
    }

    /// 第一次打开一个会话：历史里已经回答过的审批不提醒，之后实时来的照常提醒。
    fn session_list(running: bool) -> String {
        let info = SessionInfo {
            id: "s1".into(),
            title: Some("重试逻辑".into()),
            cwd: Some("/mnt/laptop/d/demo-api".into()),
            running,
            updated: None,
            archived: false,
            active: None,
            parent: None,
        };
        serde_json::to_string(&Frame {
            session: None,
            msg: ServerMsg::Sessions {
                sessions: vec![info],
                mem_available_mb: None,
                bots: None,
                features: None,
            },
        })
        .unwrap()
    }

    const DISPATCH: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cc-exec run antigravity .cc/t.md"}}]}}"#;

    /// 连上假的 hubd、订阅 s1，返回句柄（留着，丢了连接就断）和服务器那头。
    async fn attached_client() -> (
        HubClient,
        tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (client, task) =
            HubClient::new(url, Duration::from_millis(10), None, |_| {}, |_, _| {});
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;
        (client, server)
    }

    /// 历史里派过活：那个会话还在跑才去读（翻开派过活的旧会话不白读）；列表说它在跑了就读。
    #[tokio::test]
    async fn history_dispatch_reads_approvals_only_while_that_session_runs() {
        let (_client, mut server) = attached_client().await;
        for message in [
            session_list(false),
            frame(ServerMsg::Attached {
                live: 10,
                origin: None,
            }),
            event(0, 10, DISPATCH),
        ] {
            server.send(Message::Text(message.into())).await.unwrap();
        }
        let early = tokio::time::timeout(approvals::POLL * 2, next_client_msg(&mut server));
        assert!(early.await.is_err(), "会话不在跑：不读");
        server
            .send(Message::Text(session_list(true).into()))
            .await
            .unwrap();
        let asked = tokio::time::timeout(Duration::from_secs(5), next_client_msg(&mut server));
        assert_eq!(
            asked.await.unwrap(),
            approvals::request(),
            "列表说它在跑：读"
        );
    }

    /// 旧 hubd 不认 `Agents`：回一次“unknown variant `agents`”之后这条连接上不再读。
    #[tokio::test]
    async fn old_hubd_without_agents_stops_the_reads() {
        let (_client, mut server) = attached_client().await;
        for message in [
            frame(ServerMsg::Attached {
                live: 0,
                origin: None,
            }),
            event(0, 10, DISPATCH),
        ] {
            server.send(Message::Text(message.into())).await.unwrap();
        }
        let asked = tokio::time::timeout(Duration::from_secs(5), next_client_msg(&mut server));
        assert_eq!(asked.await.unwrap(), approvals::request());
        let old = Frame {
            session: None,
            msg: ServerMsg::Error {
                message: "无法解析消息：unknown variant `agents`, expected one of `start`, `list`"
                    .into(),
            },
        };
        server
            .send(Message::Text(serde_json::to_string(&old).unwrap().into()))
            .await
            .unwrap();
        let again = tokio::time::timeout(approvals::POLL * 3, next_client_msg(&mut server));
        assert!(again.await.is_err(), "不再读");
    }

    #[test]
    fn notifier_keeps_only_the_latest_request_marks() {
        let mut notifier = Notifier::default();
        assert!(notifier.observe("!approval:a-20261217-010000-000000", 0));
        assert!(
            !notifier.observe("!approval:a-20261217-010000-000000", 0),
            "同一条只弹一次"
        );
        assert!(notifier.observe("s1", 5));
        for i in 0..250 {
            assert!(notifier.observe(&format!("!approval:a-20261217-02{i:04}-000000"), 0));
        }
        let kept = notifier
            .marks
            .keys()
            .filter(|k| k.starts_with("!approval:"))
            .count();
        assert_eq!(kept, approvals::MARKS_KEPT, "请示的记录只留最近的");
        assert!(
            !notifier
                .marks
                .contains_key("!approval:a-20261217-010000-000000"),
            "最早的删掉"
        );
        assert!(notifier
            .marks
            .contains_key("!approval:a-20261217-020249-000000"));
        assert_eq!(notifier.marks.get("s1"), Some(&6), "会话的水位不动");
    }

    /// 会话里派了活：过一会儿自己去读待批准；读回来等你点的按会话名弹，点开进那个会话（12-17「协同」轮 3）。
    #[tokio::test]
    async fn reads_approvals_after_a_dispatch_and_alerts_open_ones() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (alerts_tx, mut alerts) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            |_| {},
            move |key: &str, alert: &Alert| {
                let _ = alerts_tx.send((key.to_string(), alert.clone()));
            },
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;

        let list = Frame {
            session: None,
            msg: ServerMsg::Sessions {
                sessions: vec![SessionInfo {
                    id: "s1".into(),
                    title: Some("重试逻辑".into()),
                    cwd: Some("/mnt/laptop/d/demo-api".into()),
                    running: true,
                    updated: None,
                    archived: false,
                    active: None,
                    parent: None,
                }],
                mem_available_mb: None,
                bots: None,
                features: None,
            },
        };
        let dispatch = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cc-exec run antigravity .cc/t.md"}}]}}"#;
        for message in [
            serde_json::to_string(&list).unwrap(),
            frame(ServerMsg::Attached {
                live: 0,
                origin: None,
            }),
            event(0, 10, dispatch),
        ] {
            server.send(Message::Text(message.into())).await.unwrap();
        }
        let asked = tokio::time::timeout(Duration::from_secs(10), next_client_msg(&mut server));
        assert_eq!(
            asked.await.unwrap(),
            approvals::request(),
            "见到派活后去读待批准"
        );

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let json = serde_json::json!({ "version": 1, "approvals": [{
            "id": "a-1", "created": cchub_protocol::format_utc(now), "expires": cchub_protocol::format_utc(now + 600),
            "status": "pending", "agent": "server/antigravity", "session": "s1", "where": "device", "what": "git push",
        }] });
        let reply = Frame {
            session: None,
            msg: ServerMsg::Agents {
                op: "approvals".into(),
                json: Some(json.to_string()),
                error: None,
            },
        };
        server
            .send(Message::Text(serde_json::to_string(&reply).unwrap().into()))
            .await
            .unwrap();
        let received = tokio::time::timeout(Duration::from_secs(5), alerts.recv());
        let (key, alert) = received.await.unwrap().unwrap();
        assert_eq!(key, "!approval:a-1");
        assert_eq!(alert.kind, AlertKind::Request);
        assert_eq!(alert.title, "重试逻辑 · demo-api");
        assert_eq!(alert.body, "等你批准：Antigravity 要在电脑上执行 git push");
        assert_eq!(alert.open.as_deref(), Some("s1"));
    }

    #[tokio::test]
    async fn alerts_only_for_open_or_live_approvals() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (alerts_tx, mut alerts) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            |_| {},
            move |session: &str, alert: &Alert| {
                let _ = alerts_tx.send((session.to_string(), alert.seq, alert.kind));
            },
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;

        let ask = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_use_id":"t1"}}"#;
        let answered =
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]}}"#;
        for message in [
            frame(ServerMsg::Attached {
                live: 30,
                origin: None,
            }),
            framed(0, 10, EventClass::Approval, ask),
            event(10, 20, answered),
            event(20, 30, r#"{"type":"result"}"#),
            framed(30, 40, EventClass::Question, "{}"),
        ] {
            server.send(Message::Text(message.into())).await.unwrap();
        }
        let received = tokio::time::timeout(Duration::from_secs(5), alerts.recv());
        assert_eq!(
            received.await.unwrap().unwrap(),
            ("s1".to_string(), 30, AlertKind::Question)
        );
    }

    #[tokio::test]
    #[allow(clippy::result_large_err)] // 握手回调的签名由 tungstenite 规定
    async fn requests_deflate_and_decodes_binary_batches() {
        use tokio_tungstenite::accept_hdr_async;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/ws", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let (query_tx, query_rx) = std::sync::mpsc::channel();
        let mut server = accept_hdr_async(stream, |request: &Request, response: Response| {
            let _ = query_tx.send(request.uri().query().map(str::to_string));
            Ok(response)
        })
        .await
        .unwrap();
        server.send(Message::Text(hello().into())).await.unwrap();
        assert_eq!(query_rx.recv().unwrap().as_deref(), Some("z=deflate&v=1"));
        next_client_msg(&mut server).await;

        let mut encoder = cchub_protocol::FrameEncoder::new();
        let attached = frame(ServerMsg::Attached {
            live: 0,
            origin: None,
        });
        let batch = [attached, event(0, 5, "first"), event(5, 9, "second")];
        let message = Message::Binary(encoder.encode(&batch).into());
        server.send(message).await.unwrap();
        // 文本消息照样能收（旧版 hubd 不认参数，只发文本）。
        server
            .send(Message::Text(event(9, 14, "third").into()))
            .await
            .unwrap();
        let message = Message::Binary(encoder.encode(&[event(14, 20, "fourth")]).into());
        server.send(message).await.unwrap();

        let mut payloads = Vec::new();
        while payloads.len() < 4 {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Event { payload, .. } = received.await.unwrap().unwrap() {
                payloads.push(payload);
            }
        }
        assert_eq!(payloads, ["first", "second", "third", "fourth"]);
    }

    #[tokio::test]
    async fn watching_attaches_running_sessions_without_touching_the_ui() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (watched_tx, mut watched) = mpsc::unbounded_channel();
        let (client, task) = HubClient::watching(
            url,
            Duration::from_millis(10),
            Duration::from_secs(3600),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            move |session: &str, alert: &Alert| {
                let _ = watched_tx.send((session.to_string(), alert.seq, alert.kind));
            },
        );
        tokio::spawn(task);
        let mut server = accept_hub(&listener).await;
        assert_eq!(next_client_msg(&mut server).await, ClientMsg::List);

        let info = |id: &str, running| SessionInfo {
            id: id.into(),
            title: None,
            cwd: None,
            running,
            updated: None,
            archived: false,
            active: None,
            parent: None,
        };
        let list = Frame {
            session: None,
            msg: ServerMsg::Sessions {
                sessions: vec![info("s1", true), info("ended", false)],
                mem_available_mb: None,
                bots: None,
                features: None,
            },
        };
        let list = Message::Text(serde_json::to_string(&list).unwrap().into());
        server.send(list.clone()).await.unwrap();
        let attach = ClientMsg::Attach {
            session: "s1".into(),
            after: 0,
        };
        // 只订阅运行中的，已结束的不订阅。
        assert_eq!(next_client_msg(&mut server).await, attach);

        let first = Message::Text(event(0, 5, "first").into());
        server.send(attached(5, None)).await.unwrap();
        server.send(first.clone()).await.unwrap();
        let ask = framed(5, 9, EventClass::Approval, "{}");
        server.send(Message::Text(ask.into())).await.unwrap();
        let received = tokio::time::timeout(Duration::from_secs(5), watched.recv());
        assert_eq!(
            received.await.unwrap().unwrap(),
            ("s1".to_string(), 5, AlertKind::Approval)
        );

        // 同一个会话不重复订阅：下一条客户端消息是界面发的，不是自动的。
        server.send(list).await.unwrap();
        client.send(attach.clone()).unwrap();
        assert_eq!(next_client_msg(&mut server).await, attach);

        // 界面订阅后，事件改走界面，从头重放（没有缓存）。
        server.send(attached(9, None)).await.unwrap();
        server.send(first).await.unwrap();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Event { payload, .. } = received.await.unwrap().unwrap() {
                assert_eq!(payload, "first");
                break;
            }
        }
    }

    #[tokio::test]
    async fn watching_subscribes_all_bots() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (alerts_tx, mut alerts) = mpsc::unbounded_channel();
        let (client, task) = HubClient::watching(
            url,
            Duration::from_millis(10),
            Duration::from_secs(3600),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            move |key: &str, alert: &Alert| {
                let _ = alerts_tx.send((key.to_string(), alert.seq, alert.body.clone()));
            },
        );
        tokio::spawn(task);
        let mut server = accept_hub(&listener).await;
        assert_eq!(next_client_msg(&mut server).await, ClientMsg::List);

        // bot 服务停着（running: false）也订：它恢复后发的卡片、提醒照样要弹。
        let bot = |id: &str| cchub_protocol::BotInfo {
            id: id.into(),
            title: "示例".into(),
            updated: None,
            running: false,
        };
        let list = Frame {
            session: None,
            msg: ServerMsg::Sessions {
                sessions: Vec::new(),
                mem_available_mb: None,
                bots: Some(vec![bot("@demo-bot"), bot("@demo-other")]),
                features: None,
            },
        };
        let list = Message::Text(serde_json::to_string(&list).unwrap().into());
        server.send(list.clone()).await.unwrap();
        for key in ["@demo-bot", "@demo-other"] {
            let attach = ClientMsg::Attach {
                session: key.into(),
                after: 0,
            };
            let sent = tokio::time::timeout(Duration::from_secs(5), next_client_msg(&mut server));
            assert_eq!(sent.await.expect("没订阅 bot"), attach);
        }

        let to_bot = |msg| {
            let frame = Frame {
                session: Some("@demo-bot".into()),
                msg,
            };
            Message::Text(serde_json::to_string(&frame).unwrap().into())
        };
        let card = r#"{"v":1,"n":7,"at":"2026-12-11T01:00:13Z","kind":"card","src":"c","notify":true,"card":"c1","title":"深挖 owner/repo","text":"理由","fields":[],"hash":"h","expires":"2099-01-01T00:00:00Z","actions":[]}"#;
        let attached = ServerMsg::Attached {
            live: 0,
            origin: Some("o1".into()),
        };
        server.send(to_bot(attached)).await.unwrap();
        let line = ServerMsg::Event {
            seq: 0,
            next: card.len() as u64 + 1,
            class: EventClass::Durable,
            payload: card.into(),
        };
        server.send(to_bot(line)).await.unwrap();
        let received = tokio::time::timeout(Duration::from_secs(5), alerts.recv());
        let expected = (
            "@demo-bot".to_string(),
            7,
            "等你批准：深挖 owner/repo".into(),
        );
        assert_eq!(received.await.unwrap().unwrap(), expected);

        // 已经订了的不再订：第二次的列表处理完以后，下一条客户端消息是界面发的。
        server.send(list).await.unwrap();
        let mut lists = 0;
        while lists < 2 {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Sessions { .. } = received.await.unwrap().unwrap() {
                lists += 1;
            }
        }
        client.send(ClientMsg::List).unwrap();
        let sent = tokio::time::timeout(Duration::from_secs(5), next_client_msg(&mut server));
        assert_eq!(sent.await.unwrap(), ClientMsg::List);
    }

    /// 界面靠 `live` 区分重放的历史和实时事件（历史里的旧额度不能当成最新的）。
    #[tokio::test]
    async fn forwards_history_boundary_to_the_ui() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;
        let attached = serde_json::to_string(&Frame {
            session: Some("s1".into()),
            msg: ServerMsg::Attached {
                live: 1234,
                origin: None,
            },
        })
        .unwrap();
        server.send(Message::Text(attached.into())).await.unwrap();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Attached { session, live } = received.await.unwrap().unwrap() {
                assert_eq!((session.as_str(), live), ("s1", 1234));
                break;
            }
        }
    }

    #[tokio::test]
    async fn holds_user_messages_while_device_is_offline() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();
        let mut server = accept_hub(&listener).await;
        next_client_msg(&mut server).await;

        let device = |online| {
            serde_json::to_string(&Frame {
                session: Some("s1".into()),
                msg: ServerMsg::Device { online },
            })
            .unwrap()
        };
        let mut wait_device = async |expected: bool| loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Device { online, .. } = received.await.unwrap().unwrap() {
                assert_eq!(online, expected);
                return;
            }
        };
        server
            .send(Message::Text(device(false).into()))
            .await
            .unwrap();
        wait_device(false).await;

        let input = |line: &str| ClientMsg::Input {
            session: "s1".into(),
            id: line.into(),
            line: line.into(),
        };
        let user = r#"{"type":"user"}"#;
        let reply = r#"{"type":"control_response"}"#;
        client.send(input(user)).unwrap();
        client.send(input(reply)).unwrap();

        // 审批回复照常送达，用户消息先留着。
        assert_eq!(next_client_msg(&mut server).await, input(reply));
        server
            .send(Message::Text(device(true).into()))
            .await
            .unwrap();
        wait_device(true).await;
        assert_eq!(next_client_msg(&mut server).await, input(user));
    }

    #[tokio::test]
    async fn reattaches_after_gap_and_after_reconnect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        client
            .send(ClientMsg::Attach {
                session: "s1".into(),
                after: 0,
            })
            .unwrap();

        let mut next_payload = async || loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Event { payload, .. } = received.await.unwrap().unwrap() {
                return payload;
            }
        };

        // 第一条连接：发一条，再发一条有缺口的，客户端要从缺口处重新订阅。
        let mut server = accept_hub(&listener).await;
        assert!(matches!(
            next_client_msg(&mut server).await,
            ClientMsg::Attach { after: 0, .. }
        ));
        server.send(attached(5, None)).await.unwrap();
        server
            .send(Message::Text(event(0, 5, "first").into()))
            .await
            .unwrap();
        assert_eq!(next_payload().await, "first");
        server
            .send(Message::Text(event(9, 12, "gap").into()))
            .await
            .unwrap();
        assert!(matches!(
            next_client_msg(&mut server).await,
            ClientMsg::Attach { after: 5, .. }
        ));
        drop(server);

        // 断线重连：不用调用方操作，自动从收到的位置接着订阅。
        let mut server = accept_hub(&listener).await;
        assert!(matches!(
            next_client_msg(&mut server).await,
            ClientMsg::Attach { after: 5, .. }
        ));
        server.send(attached(12, None)).await.unwrap();
        server
            .send(Message::Text(event(5, 9, "second").into()))
            .await
            .unwrap();
        assert_eq!(next_payload().await, "second");
    }

    /// 会话列表里 `hubd` 说支持的功能原样转给界面（旧版不带就是没有）。
    #[test]
    fn forwards_server_features_with_the_session_list() {
        for features in [Some(vec!["fork".to_string()]), None] {
            let frame = Frame {
                session: None,
                msg: ServerMsg::Sessions {
                    sessions: Vec::new(),
                    mem_available_mb: None,
                    bots: None,
                    features: features.clone(),
                },
            };
            let (tx, rx) = std::sync::mpsc::channel();
            let capture = |event| tx.send(event).unwrap();
            State::default().on_frame(frame, &capture, &|_, _| {});
            let Ok(UiEvent::Sessions { features: got, .. }) = rx.try_recv() else {
                panic!("没有转给界面");
            };
            assert_eq!(got, features);
        }
    }

    /// 旧版 `hubd` 不发 `Hello`，先到的是心跳：报版本不符，不报已连接。
    #[tokio::test]
    async fn reports_old_server_that_sends_no_hello() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (_client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        let (stream, _) = listener.accept().await.unwrap();
        let mut server = accept_async(stream).await.unwrap();
        server.send(Message::Ping(Vec::new().into())).await.unwrap();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            match received.await.unwrap().unwrap() {
                UiEvent::Version { server, client } => {
                    assert_eq!((server, client), (None, PROTOCOL_VERSION));
                    break;
                }
                UiEvent::Connection {
                    state: ConnectionState::Connected,
                } => panic!("没有 Hello 不能算已连接"),
                _ => {}
            }
        }
    }

    /// 发出后没收到回执的输入，重连后按原 id 补发；收到回执的不再补发，回执转给界面。
    #[tokio::test]
    async fn resends_unacked_inputs_after_reconnect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            None,
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        let input = |id: &str| ClientMsg::Input {
            session: "s1".into(),
            id: id.into(),
            line: format!("line-{id}"),
        };
        let ack = |id: &str| {
            frame(ServerMsg::Ack {
                id: id.into(),
                error: None,
            })
        };
        let mut server = accept_hub(&listener).await;
        client.send(input("a")).unwrap();
        client.send(input("b")).unwrap();
        assert_eq!(next_client_msg(&mut server).await, input("a"));
        assert_eq!(next_client_msg(&mut server).await, input("b"));
        server.send(Message::Text(ack("a").into())).await.unwrap();
        loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Ack { session, id, error } = received.await.unwrap().unwrap() {
                assert_eq!((session.as_str(), id.as_str(), error), ("s1", "a", None));
                break;
            }
        }
        drop(server);

        // 断线期间又发了一条：先补发没回执的 b，再发 c。
        client.send(input("c")).unwrap();
        let mut server = accept_hub(&listener).await;
        assert_eq!(next_client_msg(&mut server).await, input("b"));
        assert_eq!(next_client_msg(&mut server).await, input("c"));
        server.send(Message::Text(ack("b").into())).await.unwrap();
        server.send(Message::Text(ack("c").into())).await.unwrap();
        drop(server);

        // 都回执了：再重连时没有要补发的。
        let mut server = accept_hub(&listener).await;
        client.send(ClientMsg::List).unwrap();
        assert_eq!(next_client_msg(&mut server).await, ClientMsg::List);
    }

    /// 界面按日志位置要图：本机缓存里有就直接回，不问 hubd；没有再问 hubd，回来的存进本机缓存。
    #[tokio::test]
    async fn images_come_from_the_cache_first_and_replies_are_kept() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let dir = CacheDir::new("images");
        let picture = |data: &str| cchub_protocol::ImageData {
            media_type: "image/png".into(),
            data: data.into(),
        };
        let cached = Cache::new(dir.0.clone()).server(&url);
        cached.put_images("s1", 100, &[picture("QQ==")]);
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (client, task) = HubClient::new(
            url,
            Duration::from_millis(10),
            Some(Cache::new(dir.0.clone())),
            move |event| {
                let _ = events_tx.send(event);
            },
            |_, _| {},
        );
        tokio::spawn(task);
        let mut server = accept_hub(&listener).await;
        let mut next_images = async || loop {
            let received = tokio::time::timeout(Duration::from_secs(5), events.recv());
            if let UiEvent::Images { seq, images, .. } = received.await.unwrap().unwrap() {
                return (seq, images);
            }
        };
        let ask = |seq| ClientMsg::Images {
            session: "s1".into(),
            seq,
        };

        client.send(ask(100)).unwrap();
        assert_eq!(next_images().await, (100, vec![picture("QQ==")]));
        // hubd 收到的第一条就是 200：100 没有发过去。
        client.send(ask(200)).unwrap();
        assert_eq!(next_client_msg(&mut server).await, ask(200));
        let reply = frame(ServerMsg::Images {
            seq: 200,
            images: vec![picture("Qg==")],
            error: None,
        });
        server.send(Message::Text(reply.into())).await.unwrap();
        assert_eq!(next_images().await, (200, vec![picture("Qg==")]));
        assert_eq!(cached.images("s1", 200), Some(vec![picture("Qg==")]));
    }
}
