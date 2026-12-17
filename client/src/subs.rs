//! 每个会话的订阅：接收位置、提醒、本机缓存和“同步中”。只处理消息，不碰网络（连接循环在 `lib.rs`）。
//! bot 对话（键 `@<bot>`）走同一套，只有判断提醒不同（`Alerts`），缓存跟着 bot 列表清理（`listed`）。
//!
//! 一次订阅：界面要从头看（`after` 为 0）且本机有缓存时，先把缓存交给界面和提醒，再从缓存末尾向 `hubd` 续订。
//! `hubd` 回的 `Attached` 里日志身份和缓存的一致才接着用；不一致（会话目录被清理后重建、旧版 `hubd` 不报身份）
//! 或日志比已收到的还短，就删掉缓存、让界面清空（`Reset`）、从头重订。核对过以后收到的不可跳过的事件追加进缓存。
//!
//! 发出订阅后、收到它的 `Attached` 之前到的事件，属于同一连接上之前的跟读（`hubd` 每次订阅都先发 `Attached`，
//! 9da0edf 起就这样，早于协议 1），丢掉：它们没核对过身份，不能进缓存，也不能拿来判断提醒。
//! 追上 `Attached` 的 `live` 时发一次 `Synced`，界面据此解锁审批卡片。

use std::collections::{HashMap, HashSet};

use cchub_protocol::{
    bot_name, BotInfo, ClientMsg, EventClass, ImageData, Inbound, InboundAction, ServerMsg,
    SessionInfo, UiEvent,
};

use crate::approvals::is_exec;
use crate::attention::{Alert, Attention};
use crate::bot_alerts::BotAlerts;
use crate::cache::ServerCache;

#[derive(Default)]
pub(crate) struct Subs {
    subs: HashMap<String, Sub>,
    /// 这个服务器的本机缓存；为空时和没有缓存之前的行为完全一样。
    cache: Option<ServerCache>,
    /// 通知标题：会话 ID → “会话名 · 项目”，bot 键 → bot 的显示名，来自最近一次列表。
    titles: HashMap<String, String>,
    /// 见过派活、讨论（`approvals.rs` 的 `is_exec`；历史、缓存回放里的也算）的会话。
    exec_sessions: HashSet<String>,
    /// 最近一次列表里在跑的会话。
    running: HashSet<String>,
    /// 实时见到了派活、讨论，连接层取走后去读待批准。
    exec_live: bool,
    /// 在跑的会话（按最近一次列表）里见到了派活、讨论，连接层取走。
    exec_running: bool,
}

struct Sub {
    inbound: Inbound,
    alerts: Alerts,
    /// 偏移属于哪一份日志：来自缓存，或这次订阅的第一个 `Attached`；旧版 `hubd` 不报时为空。
    origin: Option<String>,
    /// 发出订阅、还没收到它的 `Attached`。
    awaiting: bool,
    /// 因为偏移超出日志末尾而从头重订：`hubd` 紧接着会为上一次订阅报一条错，不转给界面。
    swallow_error: bool,
    /// 最近一次 `Attached` 的 `live`；追上后发 `Synced` 并清空。
    live: Option<u64>,
    /// 自动订阅、界面还没要的会话：事件只用来提醒，不进界面。
    watched: bool,
}

impl Sub {
    fn new(key: &str, after: u64, watched: bool) -> Self {
        Self {
            inbound: Inbound::new(after),
            alerts: Alerts::new(key),
            origin: None,
            awaiting: true,
            swallow_error: false,
            live: None,
            watched,
        }
    }
}

/// 提醒怎么判断：会话看审批和事件（`attention.rs`），bot 对话看每行的 `notify`（`bot_alerts.rs`）。
enum Alerts {
    Session(Attention),
    Bot(BotAlerts),
}

impl Alerts {
    fn new(key: &str) -> Self {
        if bot_name(key).is_some() {
            Self::Bot(BotAlerts::default())
        } else {
            Self::Session(Attention::default())
        }
    }

    fn from_cache(key: &str) -> Self {
        if bot_name(key).is_some() {
            Self::Bot(BotAlerts::from_cache())
        } else {
            Self::Session(Attention::from_cache())
        }
    }

    fn attached(&mut self, live: u64, expected: u64) -> Vec<Alert> {
        match self {
            Self::Session(alerts) => alerts.attached(live, expected),
            Self::Bot(alerts) => alerts.attached(live, expected),
        }
    }

    fn event(&mut self, seq: u64, class: EventClass, payload: &str, expected: u64) -> Vec<Alert> {
        match self {
            Self::Session(alerts) => alerts.event(seq, class, payload, expected),
            Self::Bot(alerts) => alerts.event(seq, payload, expected),
        }
    }

    fn advanced(&mut self, expected: u64) -> Vec<Alert> {
        match self {
            Self::Session(alerts) => alerts.advanced(expected),
            Self::Bot(alerts) => alerts.advanced(expected),
        }
    }
}

impl Subs {
    pub(crate) fn new(cache: Option<ServerCache>) -> Self {
        Self {
            subs: HashMap::new(),
            cache,
            titles: HashMap::new(),
            exec_sessions: HashSet::new(),
            running: HashSet::new(),
            exec_live: false,
            exec_running: false,
        }
    }

    /// 取走“见到了派活、讨论”的两个标记：实时见到的、在跑的会话里见到的。
    pub(crate) fn take_exec(&mut self) -> (bool, bool) {
        (
            std::mem::take(&mut self.exec_live),
            std::mem::take(&mut self.exec_running),
        )
    }

    /// 最近一次列表里，派过活、讨论过的会话有没有还在跑的。
    pub(crate) fn running_exec(&self) -> bool {
        self.running
            .iter()
            .any(|id| self.exec_sessions.contains(id))
    }

    /// 会话的通知标题（会话名 · 项目）；列表里还没有时用 “CcHub”。
    pub(crate) fn title(&self, session: &str) -> String {
        self.titles
            .get(session)
            .cloned()
            .unwrap_or_else(|| "CcHub".to_string())
    }

    pub(crate) fn contains(&self, session: &str) -> bool {
        self.subs.contains_key(session)
    }

    /// 本机缓存里存过的一行日志的图片（界面按日志位置要图时先查这里）。
    pub(crate) fn cached_images(&self, session: &str, seq: u64) -> Option<Vec<ImageData>> {
        self.cache.as_ref()?.images(session, seq)
    }

    /// `hubd` 回的一行图片存进本机缓存。
    pub(crate) fn keep_images(&self, session: &str, seq: u64, images: &[ImageData]) {
        if let Some(cache) = &self.cache {
            cache.put_images(session, seq, images);
        }
    }

    /// 新订阅一个会话（界面要的，或手机端自动订阅的），返回要发给 `hubd` 的订阅。
    /// 从头订阅且有缓存时，缓存先交给界面（`watched` 时不交）和提醒，再从缓存末尾续订。
    pub(crate) fn subscribe(
        &mut self,
        session: &str,
        after: u64,
        watched: bool,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> ClientMsg {
        let mut sub = Sub::new(session, after, watched);
        if let (Some(cache), 0) = (&self.cache, after) {
            if let Some(opened) = cache.open(session) {
                // 历史边界先报缓存末尾，hubd 回了再报真的。
                if !watched {
                    on_event(UiEvent::Attached {
                        session: session.to_string(),
                        live: opened.end,
                    });
                }
                sub.alerts = Alerts::from_cache(session);
                let titles = &self.titles;
                let mut exec = false;
                let end = cache.replay(session, &opened, |record| {
                    exec = exec || is_exec(record.payload);
                    let alerts =
                        sub.alerts
                            .event(record.seq, record.class, record.payload, record.next);
                    deliver(on_attention, titles, session, alerts);
                    if !watched {
                        on_event(UiEvent::Event {
                            session: session.to_string(),
                            class: record.class,
                            seq: record.seq,
                            payload: record.payload.to_string(),
                        });
                    }
                });
                sub.inbound = Inbound::new(end);
                sub.origin = Some(opened.origin);
                if exec && bot_name(session).is_none() {
                    self.exec_sessions.insert(session.to_string());
                    self.exec_running |= self.running.contains(session);
                }
            }
        }
        let after = sub.inbound.expected();
        self.subs.insert(session.to_string(), sub);
        ClientMsg::Attach {
            session: session.to_string(),
            after,
        }
    }

    /// 重连：每个会话从已收到的位置续订。
    pub(crate) fn reattach_all(&mut self) -> Vec<ClientMsg> {
        self.subs
            .iter_mut()
            .map(|(session, sub)| {
                sub.awaiting = true;
                sub.swallow_error = false;
                ClientMsg::Attach {
                    session: session.clone(),
                    after: sub.inbound.expected(),
                }
            })
            .collect()
    }

    /// `hubd` 回了 `Attached`。接不上时返回从头重订的消息。
    pub(crate) fn attached(
        &mut self,
        session: &str,
        live: u64,
        origin: Option<String>,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> Vec<ClientMsg> {
        let Some(sub) = self.subs.get_mut(session) else {
            return Vec::new();
        };
        let expected = sub.inbound.expected();
        let same_log = sub.origin.is_none() || sub.origin == origin;
        if live < expected || !same_log {
            return vec![self.reset(session, live < expected, on_event)];
        }
        sub.awaiting = false;
        if sub.origin.is_none() && origin.is_some() {
            // 从头订阅、第一次知道日志身份：从这里开始建缓存。中途才知道的接不上，不建。
            if let (Some(cache), Some(origin), 0) = (&self.cache, &origin, expected) {
                cache.create(session, origin);
            }
            sub.origin = origin;
        }
        sub.live = Some(live);
        if !sub.watched {
            on_event(UiEvent::Attached {
                session: session.to_string(),
                live,
            });
        }
        let alerts = sub.alerts.attached(live, expected);
        deliver(on_attention, &self.titles, session, alerts);
        caught_up(session, sub, on_event);
        Vec::new()
    }

    /// 已显示的内容接不上 `hubd` 的日志：删缓存、让界面清空、从头重订。
    fn reset(&mut self, session: &str, beyond_end: bool, on_event: &impl Fn(UiEvent)) -> ClientMsg {
        if let Some(cache) = &self.cache {
            cache.remove(session);
        }
        let watched = self.subs.get(session).is_some_and(|sub| sub.watched);
        if !watched {
            on_event(UiEvent::Reset {
                session: session.to_string(),
            });
        }
        let mut sub = Sub::new(session, 0, watched);
        // 偏移超出日志末尾时，hubd 在 `Attached` 后面还会报一条“日志已被清理”。
        sub.swallow_error = beyond_end;
        self.subs.insert(session.to_string(), sub);
        ClientMsg::Attach {
            session: session.to_string(),
            after: 0,
        }
    }

    /// 收到 `Event` / `Skipped`。发现缺口时返回续订的消息。
    pub(crate) fn stream(
        &mut self,
        session: &str,
        msg: ServerMsg,
        on_event: &impl Fn(UiEvent),
        on_attention: &impl Fn(&str, &Alert),
    ) -> Vec<ClientMsg> {
        let Some(sub) = self.subs.get_mut(session) else {
            return Vec::new();
        };
        if sub.awaiting {
            return Vec::new();
        }
        let from = sub.inbound.expected();
        let Some(action) = sub.inbound.on_message(msg) else {
            return Vec::new();
        };
        let expected = sub.inbound.expected();
        match action {
            InboundAction::Apply {
                class,
                seq,
                payload,
            } => {
                if let Some(cache) = &self.cache {
                    cache.push(session, seq, expected, class, &payload);
                }
                if bot_name(session).is_none() && is_exec(&payload) {
                    self.exec_sessions.insert(session.to_string());
                    self.exec_running |= self.running.contains(session);
                    self.exec_live |= !sub.live.is_some_and(|live| seq < live);
                }
                let alerts = sub.alerts.event(seq, class, &payload, expected);
                deliver(on_attention, &self.titles, session, alerts);
                if !sub.watched {
                    on_event(UiEvent::Event {
                        session: session.to_string(),
                        class,
                        seq,
                        payload,
                    });
                }
            }
            InboundAction::Skipped => {
                if let Some(cache) = &self.cache {
                    cache.skip(session, from, expected);
                }
                let alerts = sub.alerts.advanced(expected);
                deliver(on_attention, &self.titles, session, alerts);
            }
            InboundAction::Resync { after } => {
                sub.awaiting = true;
                return vec![ClientMsg::Attach {
                    session: session.to_string(),
                    after,
                }];
            }
            InboundAction::Duplicate => {}
        }
        caught_up(session, sub, on_event);
        Vec::new()
    }

    /// 这条会话的错误不转给界面：从头重订之前那次订阅的“日志已被清理”。只吞一条。
    pub(crate) fn swallow_error(&mut self, session: &str) -> bool {
        self.subs
            .get_mut(session)
            .is_some_and(|sub| std::mem::take(&mut sub.swallow_error))
    }

    /// 收到完整的会话列表（配了 bot 的服务器还带 bot 列表）：记下通知标题；服务器上已经没有的会话、bot，
    /// 本机缓存也删掉。会话列表只管会话的缓存，bot 列表只管 bot 的。
    /// 空列表、没带 bot 列表（旧 hubd、没配 bot）不动对应的缓存：服务器读目录失败时也会是空的，删了只能重下。
    pub(crate) fn listed(&mut self, sessions: &[SessionInfo], bots: Option<&[BotInfo]>) {
        for info in sessions {
            self.titles.insert(info.id.clone(), title_of(info));
        }
        self.running = sessions
            .iter()
            .filter(|s| s.running)
            .map(|s| s.id.clone())
            .collect();
        for bot in bots.unwrap_or_default() {
            self.titles.insert(bot.id.clone(), bot.title.clone());
        }
        let Some(cache) = &self.cache else {
            return;
        };
        let sessions: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        let bots: HashSet<&str> = bots
            .unwrap_or_default()
            .iter()
            .map(|b| b.id.as_str())
            .collect();
        if sessions.is_empty() && bots.is_empty() {
            return;
        }
        // 空的那一种不动。
        cache.retain(|key| {
            let listed = if bot_name(key).is_some() {
                &bots
            } else {
                &sessions
            };
            listed.is_empty() || listed.contains(key)
        });
    }

    /// 收完一批消息后把缓存落盘。
    pub(crate) fn flush(&self) {
        if let Some(cache) = &self.cache {
            cache.flush();
        }
    }
}

/// 通知标题：“会话名 · 项目文件夹”；没有会话名（还没生成）时只用项目文件夹，都没有时 “CcHub”。
fn title_of(info: &SessionInfo) -> String {
    let project = info
        .cwd
        .as_deref()
        .and_then(|cwd| cwd.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next())
        .filter(|name| !name.is_empty());
    match (info.title.as_deref().filter(|t| !t.is_empty()), project) {
        (Some(title), Some(project)) => format!("{title} · {project}"),
        (Some(title), None) => title.to_string(),
        (None, Some(project)) => project.to_string(),
        (None, None) => "CcHub".to_string(),
    }
}

/// 把提醒交给回调前填上标题（会话名 · 项目）；列表里还没有这个会话时用 “CcHub”。
fn deliver(
    on_attention: &impl Fn(&str, &Alert),
    titles: &HashMap<String, String>,
    session: &str,
    alerts: Vec<Alert>,
) {
    for mut alert in alerts {
        alert.title = titles
            .get(session)
            .cloned()
            .unwrap_or_else(|| "CcHub".to_string());
        on_attention(session, &alert);
    }
}

/// 追上了 `Attached` 时的日志长度：发一次 `Synced`。
fn caught_up(session: &str, sub: &mut Sub, on_event: &impl Fn(UiEvent)) {
    if sub.live.is_some_and(|live| sub.inbound.expected() >= live) {
        sub.live = None;
        if !sub.watched {
            on_event(UiEvent::Synced {
                session: session.to_string(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attention::AlertKind;
    use crate::cache::Cache;
    use cchub_protocol::EventClass;
    use std::cell::RefCell;
    use std::path::PathBuf;
    use EventClass::{Approval, Durable};

    const URL: &str = "ws://hub:7878/ws";
    const ASK: &str = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_use_id":"t1"}}"#;
    const ANSWERED: &str =
        r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]}}"#;

    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("cchub-subs-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// 重启后的新实例，指向同一个目录。
        fn cache(&self) -> ServerCache {
            Cache::new(self.0.clone()).server(URL)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 发给界面的事件（简写）和提醒（位置、种类；标题、正文另记）。
    #[derive(Default)]
    struct Seen {
        ui: RefCell<Vec<String>>,
        alerts: RefCell<Vec<(u64, AlertKind)>>,
        titles: RefCell<Vec<String>>,
        bodies: RefCell<Vec<String>>,
    }

    impl Seen {
        fn ui(&self) -> impl Fn(UiEvent) + '_ {
            move |event| {
                let brief = match event {
                    UiEvent::Attached { live, .. } => format!("attached {live}"),
                    UiEvent::Event { seq, payload, .. } => format!("event {seq} {payload}"),
                    UiEvent::Synced { .. } => "synced".to_string(),
                    UiEvent::Reset { .. } => "reset".to_string(),
                    other => format!("{other:?}"),
                };
                self.ui.borrow_mut().push(brief);
            }
        }

        fn alert(&self) -> impl Fn(&str, &Alert) + '_ {
            move |_, alert| {
                self.alerts.borrow_mut().push((alert.seq, alert.kind));
                self.titles.borrow_mut().push(alert.title.clone());
                self.bodies.borrow_mut().push(alert.body.clone());
            }
        }

        fn take(&self) -> Vec<String> {
            self.ui.take()
        }
    }

    fn event(seq: u64, next: u64, payload: &str) -> ServerMsg {
        ServerMsg::Event {
            seq,
            next,
            class: cchub_protocol::classify(payload),
            payload: payload.into(),
        }
    }

    fn info(id: &str) -> SessionInfo {
        SessionInfo {
            id: id.into(),
            title: None,
            cwd: None,
            running: false,
            updated: None,
            archived: false,
            active: None,
            parent: None,
        }
    }

    fn attach(after: u64) -> ClientMsg {
        ClientMsg::Attach {
            session: "s1".into(),
            after,
        }
    }

    /// 本机缓存里有 s1 的两条事件：0..5 first，5..9 second，属于身份为 `origin` 的日志。
    fn cached(temp: &Temp, origin: &str) {
        let cache = temp.cache();
        cache.create("s1", origin);
        cache.push("s1", 0, 5, Durable, "first");
        cache.push("s1", 5, 9, Durable, "second");
        cache.flush();
    }

    /// 缓存里有哪些事件（另开一个实例读，像重启后一样）。
    fn cached_rows(temp: &Temp) -> Option<(String, Vec<String>)> {
        let cache = temp.cache();
        let opened = cache.open("s1")?;
        let mut rows = Vec::new();
        cache.replay("s1", &opened, |r| {
            rows.push(format!("{} {}", r.seq, r.payload))
        });
        Some((opened.origin, rows))
    }

    #[test]
    fn cached_session_shows_before_hubd_answers_and_resumes_from_its_end() {
        let temp = Temp::new("hit");
        cached(&temp, "o1");
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));

        assert_eq!(subs.subscribe("s1", 0, false, &ui, &alert), attach(9));
        assert_eq!(
            seen.take(),
            ["attached 9", "event 0 first", "event 5 second"]
        );

        assert!(subs
            .attached("s1", 12, Some("o1".into()), &ui, &alert)
            .is_empty());
        assert!(subs
            .stream("s1", event(9, 12, "third"), &ui, &alert)
            .is_empty());
        assert_eq!(seen.take(), ["attached 12", "event 9 third", "synced"]);

        subs.flush();
        let rows = vec!["0 first".to_string(), "5 second".into(), "9 third".into()];
        assert_eq!(cached_rows(&temp), Some(("o1".to_string(), rows)));
    }

    #[test]
    fn cache_of_a_rebuilt_log_is_dropped_and_the_session_restarts_from_zero() {
        let temp = Temp::new("rebuilt");
        cached(&temp, "old");
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        seen.take();

        let again = subs.attached("s1", 20, Some("new".into()), &ui, &alert);
        assert_eq!(again, [attach(0)]);
        assert_eq!(seen.take(), ["reset"]);
        assert_eq!(cached_rows(&temp), None);

        subs.attached("s1", 4, Some("new".into()), &ui, &alert);
        subs.stream("s1", event(0, 4, "fresh"), &ui, &alert);
        assert_eq!(seen.take(), ["attached 4", "event 0 fresh", "synced"]);
        subs.flush();
        let rows = vec!["0 fresh".to_string()];
        assert_eq!(cached_rows(&temp), Some(("new".to_string(), rows)));
    }

    #[test]
    fn old_hubd_without_origin_drops_the_cache_once_and_writes_none() {
        let temp = Temp::new("old-hubd");
        cached(&temp, "o1");
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        seen.take();

        assert_eq!(subs.attached("s1", 9, None, &ui, &alert), [attach(0)]);
        assert!(subs.attached("s1", 9, None, &ui, &alert).is_empty());
        subs.stream("s1", event(0, 5, "first"), &ui, &alert);
        subs.stream("s1", event(5, 9, "second"), &ui, &alert);
        assert_eq!(
            seen.take(),
            [
                "reset",
                "attached 9",
                "event 0 first",
                "event 5 second",
                "synced"
            ]
        );
        subs.flush();
        assert_eq!(cached_rows(&temp), None);
    }

    #[test]
    fn log_shorter_than_received_restarts_from_zero_without_showing_the_error() {
        let temp = Temp::new("shorter");
        cached(&temp, "o1");
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        seen.take();

        // hubd 的日志只有 3 字节，比缓存的 9 短：先回 Attached，再报“日志已被清理”。
        assert_eq!(
            subs.attached("s1", 3, Some("o1".into()), &ui, &alert),
            [attach(0)]
        );
        assert_eq!(seen.take(), ["reset"]);
        assert!(subs.swallow_error("s1"), "紧跟着的那条错误不转给界面");
        assert!(!subs.swallow_error("s1"), "只吞一条");
    }

    #[test]
    fn synced_is_sent_once_when_history_is_caught_up() {
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(None);
        assert_eq!(subs.subscribe("s1", 0, false, &ui, &alert), attach(0));
        subs.attached("s1", 9, Some("o1".into()), &ui, &alert);
        subs.stream("s1", event(0, 5, "first"), &ui, &alert);
        subs.stream("s1", event(5, 9, "second"), &ui, &alert);
        subs.stream("s1", event(9, 12, "live"), &ui, &alert);
        assert_eq!(
            seen.take(),
            [
                "attached 9",
                "event 0 first",
                "event 5 second",
                "synced",
                "event 9 live"
            ]
        );

        // 日志是空的：一订阅就追上了。
        subs.subscribe("s2", 0, false, &ui, &alert);
        subs.attached("s2", 0, Some("o2".into()), &ui, &alert);
        assert_eq!(seen.take(), ["attached 0", "synced"]);
    }

    #[test]
    fn events_before_attached_belong_to_the_previous_follow_and_are_dropped() {
        let temp = Temp::new("stale");
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        assert!(subs
            .stream("s1", event(0, 5, "stale"), &ui, &alert)
            .is_empty());
        assert_eq!(seen.take(), Vec::<String>::new());

        subs.attached("s1", 5, Some("o1".into()), &ui, &alert);
        subs.stream("s1", event(0, 5, "first"), &ui, &alert);
        assert_eq!(seen.take(), ["attached 5", "event 0 first", "synced"]);
        subs.flush();
        let rows = vec!["0 first".to_string()];
        assert_eq!(cached_rows(&temp), Some(("o1".to_string(), rows)));
    }

    #[test]
    fn reconnect_resumes_from_the_received_position() {
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(None);
        subs.subscribe("s1", 0, false, &ui, &alert);
        subs.attached("s1", 5, Some("o1".into()), &ui, &alert);
        subs.stream("s1", event(0, 5, "first"), &ui, &alert);
        seen.take();

        assert_eq!(subs.reattach_all(), [attach(5)]);
        subs.attached("s1", 9, Some("o1".into()), &ui, &alert);
        subs.stream("s1", event(5, 9, "second"), &ui, &alert);
        assert_eq!(seen.take(), ["attached 9", "event 5 second", "synced"]);
    }

    #[test]
    fn pruned_sessions_lose_their_cache_when_the_list_arrives() {
        let temp = Temp::new("listed");
        {
            let cache = temp.cache();
            for session in ["s1", "s2"] {
                cache.create(session, "o1");
                cache.push(session, 0, 5, Durable, "first");
            }
            cache.flush();
        }
        let mut subs = Subs::new(Some(temp.cache()));
        // 空列表可能是服务器读目录失败，不动。
        subs.listed(&[], None);
        assert!(temp.cache().open("s2").is_some());
        subs.listed(&[info("s1")], None);
        assert!(temp.cache().open("s1").is_some());
        assert!(temp.cache().open("s2").is_none());
    }

    fn bot(id: &str) -> BotInfo {
        BotInfo {
            id: id.into(),
            title: "示例".into(),
            updated: None,
            running: true,
        }
    }

    #[test]
    fn listed_keeps_bot_caches() {
        let temp = Temp::new("bots-listed");
        {
            let cache = temp.cache();
            for key in ["s1", "@demo-bot", "@demo-gone"] {
                cache.create(key, "o1");
                cache.push(key, 0, 5, Durable, "first");
            }
            cache.flush();
        }
        let kept = |key: &str| temp.cache().open(key).is_some();
        let mut subs = Subs::new(Some(temp.cache()));
        // 会话列表只管会话的缓存；旧 hubd、没配 bot 的服务器不带 bots，bot 的缓存不动。
        subs.listed(&[info("s1")], None);
        assert!(kept("@demo-bot") && kept("@demo-gone"));
        // 空的 bot 列表可能是服务器读目录失败，不动。
        subs.listed(&[info("s1")], Some(&[]));
        assert!(kept("@demo-gone"));
        subs.listed(&[info("s1")], Some(&[bot("@demo-bot")]));
        assert!(kept("s1") && kept("@demo-bot"));
        assert!(!kept("@demo-gone"), "服务器上已经没有的 bot");
    }

    #[test]
    fn approval_left_open_in_the_cache_alerts_only_if_still_open_on_hubd() {
        let temp = Temp::new("alerts");
        let cache = temp.cache();
        cache.create("s1", "o1");
        cache.push("s1", 0, 10, Approval, ASK);
        cache.flush();
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());

        // 服务器上没有新内容：仍在等人回答。
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        assert_eq!(seen.alerts.take(), [], "回放缓存时不提醒");
        subs.attached("s1", 10, Some("o1".into()), &ui, &alert);
        assert_eq!(seen.alerts.take(), [(0, AlertKind::Approval)]);

        // 关着的时候在别处回答了：hubd 补来的历史里有结果，不提醒。
        let mut subs = Subs::new(Some(temp.cache()));
        subs.subscribe("s1", 0, false, &ui, &alert);
        subs.attached("s1", 20, Some("o1".into()), &ui, &alert);
        subs.stream("s1", event(10, 20, ANSWERED), &ui, &alert);
        assert_eq!(seen.alerts.take(), []);
    }

    #[test]
    fn watched_sessions_use_the_cache_for_alerts_only() {
        let temp = Temp::new("watched");
        let cache = temp.cache();
        cache.create("s1", "o1");
        cache.push("s1", 0, 10, Approval, ASK);
        cache.flush();
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(Some(temp.cache()));

        assert_eq!(subs.subscribe("s1", 0, true, &ui, &alert), attach(10));
        subs.attached("s1", 10, Some("o1".into()), &ui, &alert);
        assert_eq!(seen.take(), Vec::<String>::new(), "界面没要，不发给界面");
        assert_eq!(seen.alerts.take(), [(0, AlertKind::Approval)]);
    }

    #[test]
    fn alerts_are_titled_with_the_session_name_and_project() {
        let seen = Seen::default();
        let (ui, alert) = (seen.ui(), seen.alert());
        let mut subs = Subs::new(None);
        let titled = SessionInfo {
            title: Some("修登录页".into()),
            cwd: Some("/mnt/desktop/d/shop".into()),
            ..info("s1")
        };
        let untitled = SessionInfo {
            cwd: Some("/mnt/desktop/d/cchub/".into()),
            ..info("s2")
        };
        subs.listed(&[titled, untitled], None);
        for session in ["s1", "s2", "s3"] {
            subs.subscribe(session, 0, false, &ui, &alert);
            subs.attached(session, 0, Some("o".into()), &ui, &alert);
            subs.stream(session, event(0, 10, ASK), &ui, &alert);
        }
        assert_eq!(seen.titles.take(), ["修登录页 · shop", "cchub", "CcHub"]);
    }

    const BOT: &str = "@demo-bot";
    const HOUR: u64 = 3600;
    const DAY: u64 = 24 * HOUR;

    fn now() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    /// bot 对话的一行（行格式见 testdata/bots/），`ago` 秒之前写的；`rest` 是 `kind` 和它的键。
    fn bot_line(n: u64, ago: u64, rest: &str) -> String {
        let at = cchub_protocol::format_utc(now() - ago);
        format!(r#"{{"v":1,"n":{n},"at":"{at}","src":"t{n}",{rest}}}"#)
    }

    /// 一张要弹通知的卡片（等你批准），`expires_in` 秒后到期，负数是已经过期。
    fn bot_card(n: u64, ago: u64, card: &str, title: &str, expires_in: i64) -> String {
        let expires = cchub_protocol::format_utc(now().saturating_add_signed(expires_in));
        let rest = format!(
            r#""kind":"card","notify":true,"card":"{card}","title":"{title}","text":"理由","fields":[["标题","{title}"]],"hash":"h{n}","expires":"{expires}","actions":[["approve","批准"],["deny","拒绝"]]"#
        );
        bot_line(n, ago, &rest)
    }

    fn bot_notice(n: u64, ago: u64, title: &str) -> String {
        let rest = format!(
            r#""kind":"notice","notify":true,"level":"alert","title":"{title}","text":"详情""#
        );
        bot_line(n, ago, &rest)
    }

    fn bot_muted(n: u64, muted: bool) -> String {
        bot_line(n, 0, &format!(r#""kind":"settings","muted":{muted}"#))
    }

    /// 把几行按顺序排进日志（每行占它的字节数加换行），从 `from` 开始；返回事件和排完后的日志长度。
    /// 位置和行编号 `n` 故意不同，测得出提醒用的是哪个。
    fn laid_out(from: u64, lines: &[String]) -> (Vec<ServerMsg>, u64) {
        let mut seq = from;
        let events = lines
            .iter()
            .map(|line| {
                let next = seq + line.len() as u64 + 1;
                let msg = event(seq, next, line);
                seq = next;
                msg
            })
            .collect();
        (events, seq)
    }

    /// 订阅 bot，`history` 是订阅时日志里已有的行，`live` 是之后才写的。
    fn follow_bot(subs: &mut Subs, seen: &Seen, history: &[String], live: &[String]) {
        let (ui, alert) = (seen.ui(), seen.alert());
        let (old, end) = laid_out(0, history);
        let (new, _) = laid_out(end, live);
        subs.subscribe(BOT, 0, false, &ui, &alert);
        subs.attached(BOT, end, Some("o1".into()), &ui, &alert);
        for msg in old.into_iter().chain(new) {
            subs.stream(BOT, msg, &ui, &alert);
        }
    }

    #[test]
    fn bot_history_alerts_only_open_cards_and_recent() {
        let seen = Seen::default();
        let mut subs = Subs::new(None);
        let history = [
            bot_card(1, HOUR, "c1", "还在等你", 23 * HOUR as i64),
            bot_card(2, HOUR, "c2", "已经批了", 23 * HOUR as i64),
            bot_line(
                3,
                HOUR,
                r#""kind":"card_state","card":"c2","state":"approved""#,
            ),
            bot_card(4, 2 * DAY, "c4", "过期了", -(DAY as i64)),
            bot_notice(5, 7 * HOUR, "七小时前的提醒"),
            bot_notice(6, HOUR, "一小时前的提醒"),
            bot_line(7, HOUR, r#""kind":"report","title":"日报","result":{}"#),
        ];
        follow_bot(&mut subs, &seen, &history, &[]);
        assert_eq!(
            seen.alerts.take(),
            [(1, AlertKind::Bot), (6, AlertKind::Bot)],
            "还开着、没过期的卡片和 6 小时内的提醒；提醒记的是行编号"
        );
    }

    #[test]
    fn live_bot_lines_alert_when_marked() {
        let seen = Seen::default();
        let mut subs = Subs::new(None);
        let live = [
            bot_notice(1, 7 * HOUR, "实时到的就弹"),
            bot_line(2, 0, r#""kind":"report","title":"日报","result":{}"#),
            bot_card(3, 0, "c3", "新卡片", DAY as i64),
        ];
        follow_bot(&mut subs, &seen, &[], &live);
        assert_eq!(
            seen.alerts.take(),
            [(1, AlertKind::Bot), (3, AlertKind::Bot)]
        );
    }

    #[test]
    fn muted_bot_alerts_nothing() {
        // 静音之后：历史里还开着的卡片、实时来的提醒都不弹；取消静音后的照弹。
        let seen = Seen::default();
        let mut subs = Subs::new(None);
        let history = [
            bot_card(1, HOUR, "c1", "卡片", DAY as i64),
            bot_muted(2, true),
        ];
        let live = [
            bot_notice(3, 0, "静音时来的"),
            bot_muted(4, false),
            bot_notice(5, 0, "取消静音后来的"),
        ];
        follow_bot(&mut subs, &seen, &history, &live);
        assert_eq!(seen.alerts.take(), [(5, AlertKind::Bot)]);

        // 静音期间写的，取消静音以后也不补弹。
        let seen = Seen::default();
        let mut subs = Subs::new(None);
        let history = [
            bot_muted(1, true),
            bot_card(2, HOUR, "c2", "静音时来的卡片", DAY as i64),
            bot_muted(3, false),
        ];
        follow_bot(&mut subs, &seen, &history, &[]);
        assert_eq!(seen.alerts.take(), []);
    }

    #[test]
    fn bot_alerts_name_the_bot_and_say_what_it_wants() {
        let seen = Seen::default();
        let mut subs = Subs::new(None);
        subs.listed(&[], Some(&[bot(BOT)]));
        let live = [
            bot_card(1, 0, "c1", "深挖 owner/repo", DAY as i64),
            bot_line(
                2,
                0,
                r#""kind":"card_state","notify":true,"card":"c1","state":"failed","text":"失败，可重新批准","actions":[["approve","重新批准"]]"#,
            ),
            bot_notice(3, 0, "每日热门 运行失败"),
            bot_line(
                4,
                0,
                r#""kind":"report","notify":true,"title":"深挖 owner/repo","result":{"summary":"值得用。\n第二行","items":[]}"#,
            ),
        ];
        follow_bot(&mut subs, &seen, &[], &live);
        assert_eq!(seen.titles.take(), ["示例"; 4], "标题是 bot 的显示名");
        assert_eq!(
            seen.bodies.take(),
            [
                "等你批准：深挖 owner/repo",
                "深挖 owner/repo：失败，可重新批准",
                "每日热门 运行失败：详情",
                "深挖 owner/repo：值得用。",
            ]
        );
    }

    #[test]
    fn bot_alerts_use_n_watermark_across_reset() {
        // bot 服务整理日志会整份换文件：位置变小、行编号不变。通知水位（桌面端、手机端的 Notifier）按提醒的
        // seq 记，bot 的 seq 是行编号：换文件后还开着的卡片不重弹，之后的新提醒照弹。
        let fired = RefCell::new(Vec::new());
        let notifier = RefCell::new(crate::Notifier::default());
        let alert = |key: &str, alert: &Alert| {
            if notifier.borrow_mut().observe(key, alert.seq) {
                fired.borrow_mut().push(alert.seq);
            }
        };
        let ui = |_: UiEvent| {};
        let mut subs = Subs::new(None);
        let report = |n| bot_line(n, DAY, r#""kind":"report","title":"日报","result":{}"#);
        let card = bot_card(4, 0, "c4", "还在等你", DAY as i64);
        let (old, end) = laid_out(0, &[report(1), report(2), report(3)]);
        let (live, _) = laid_out(end, std::slice::from_ref(&card));
        subs.subscribe(BOT, 0, false, &ui, &alert);
        subs.attached(BOT, end, Some("o1".into()), &ui, &alert);
        for msg in old.into_iter().chain(live) {
            subs.stream(BOT, msg, &ui, &alert);
        }
        assert_eq!(fired.borrow().as_slice(), [4]);

        // 整理后的新文件只剩卡片 4（还开着）：身份变了，清掉重订。
        let (rewritten, end) = laid_out(0, &[card]);
        let again = subs.attached(BOT, end, Some("o2".into()), &ui, &alert);
        let from_zero = ClientMsg::Attach {
            session: BOT.into(),
            after: 0,
        };
        assert_eq!(again, [from_zero]);
        subs.attached(BOT, end, Some("o2".into()), &ui, &alert);
        let (live, _) = laid_out(end, &[bot_notice(5, 0, "整理后的新提醒")]);
        for msg in rewritten.into_iter().chain(live) {
            subs.stream(BOT, msg, &ui, &alert);
        }
        assert_eq!(fired.take(), [4, 5]);
    }
}
