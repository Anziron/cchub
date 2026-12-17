//! 服务器上的智能体等你批准时的通知（12-17「协同」放开权限轮 3，用户定：不经 bot，cchub 自己读、自己弹）。
//!
//! 请示（`cc-agents hub approvals` 的待批准，群聊里的请示卡片）不在会话日志里，`attention.rs` 看不到，要另外读。
//! 下面三样有一样就每 [`POLL`] 读一次（[`request`]）：
//! - [`ACTIVE`] 之内实时见过派活、讨论（[`is_exec`]）；
//! - [`RUNNING_FRESH`] 之内的会话列表里，派过活、讨论过的会话（历史、缓存回放里见过的也算）还在跑：跑了很久的派活、
//!   重启时正在跑的派活靠它；会话被空闲回收、不跑了就停。只看历史不看在不在跑的话，翻开一个派过活的旧会话也会白读；
//! - 上一次读回来还有等你点的。
//!
//! 手机端每 15 秒取一次列表，第二样一直跟得上；电脑上列表只在打开、切回窗口时取，主要靠第一样。终端里派的活这里
//! 看不到（没有会话事件），只有设备页开着时读。回复照常转给界面；界面自己读回来的也在这里看，是同一份数据。
//! 旧 cc-agents 不认 `approvals`、旧 hubd 不认 `Agents` 时，这条连接上不再读，重连再试。
//!
//! 每条等你点、没过期的请示弹一次：键是 `!approval:<编号>`（会话的水位是日志位置，不能混用），去重靠调用方的水位；
//! 标题是会话名（同会话的提醒），点开进那个会话（[`Alert::open`]）。正文和界面输入框上面那行一样
//! （`web/src/groupChat.ts` 的 `pendingText`）：“等你批准：Antigravity 要在电脑上执行 git push”。

use std::time::{Duration, Instant};

use cchub_protocol::{parse_utc, ClientMsg};
use serde::Deserialize;

use crate::attention::{clip, Alert, AlertKind};

/// 读的间隔（测试里短，免得等）。
pub(crate) const POLL: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 20_000 });
/// 见过派活、讨论之后这么久没再见、也没有等你点的，就不读了（派活一般几分钟到半小时）。
pub(crate) const ACTIVE: Duration = Duration::from_secs(90 * 60);
/// 列表说派过活的会话还在跑：这么久之内的列表才算数（手机端 15 秒取一次列表）。
pub(crate) const RUNNING_FRESH: Duration = Duration::from_secs(120);
/// 连接循环多久看一次该不该读（测试里短，免得等）。
pub(crate) const TICK: Duration = Duration::from_millis(if cfg!(test) { 50 } else { 5000 });
/// 正文里的命令最多这么多字（同界面的 `WHAT_MAX`）。
const WHAT_MAX: usize = 60;
/// 回复的 `op`。
pub(crate) const OP: &str = "approvals";
/// 提醒去重的键：`!approval:<编号>`（会话 ID 不会以 `!` 开头）。
pub(crate) const KEY_PREFIX: &str = "!approval:";
/// 去重记录里请示的键最多留这么多（编号按时间排，删最早的；请示 10 分钟就过期，留着只是防重复弹）。
pub(crate) const MARKS_KEPT: usize = 200;

/// 读一次待批准的请求。
pub(crate) fn request() -> ClientMsg {
    ClientMsg::Agents {
        op: OP.to_string(),
        body: String::new(),
    }
}

/// 这条会话事件是不是派活、讨论的那一步（Claude 调 `cc-exec run` / `ask` 的工具调用）。宁多勿少：多了只是多读几次。
pub(crate) fn is_exec(payload: &str) -> bool {
    // 工具调用的块是 `"type":"tool_use"`；工具结果里只有 `"tool_use_id"`，不会被认成。
    payload.contains("\"tool_use\"")
        && (payload.contains("cc-exec run ") || payload.contains("cc-exec ask "))
}

#[derive(Debug, Default)]
pub(crate) struct Approvals {
    /// 最近一次实时见到派活、讨论。
    exec_seen: Option<Instant>,
    /// 最近一次会话列表说派过活、讨论过的会话还在跑。
    running_exec: Option<Instant>,
    /// 上一次读回来还有等你点的。
    pending: bool,
    /// 上一次自己发出读取。
    asked: Option<Instant>,
    /// 旧 cc-agents 不认 `approvals`、旧 hubd 不认 `Agents`：这条连接上不再读。
    gone: bool,
}

impl Approvals {
    /// 会话事件里见到派活、讨论。
    pub(crate) fn saw_exec(&mut self, now: Instant) {
        self.exec_seen = Some(now);
    }

    /// 刚拿到的会话列表里，派过活、讨论过的会话有没有还在跑的。
    pub(crate) fn running(&mut self, now: Instant, any: bool) {
        self.running_exec = any.then_some(now);
    }

    /// 该不该读一次；该的话记下这次读的时间。
    pub(crate) fn due(&mut self, now: Instant) -> bool {
        let within = |at: Option<Instant>, span: Duration| {
            at.is_some_and(|at| now.saturating_duration_since(at) < span)
        };
        let active = self.pending
            || within(self.exec_seen, ACTIVE)
            || within(self.running_exec, RUNNING_FRESH);
        let waited = self
            .asked
            .is_none_or(|asked| now.saturating_duration_since(asked) >= POLL);
        if self.gone || !active || !waited {
            return false;
        }
        self.asked = Some(now);
        true
    }

    /// 收到 `approvals` 的回复（谁读的都算），返回要弹的：键和提醒（标题由调用方按会话填）。`now` 是 Unix 秒。
    pub(crate) fn reply(
        &mut self,
        json: Option<&str>,
        error: Option<&str>,
        now: u64,
    ) -> Vec<(String, Alert)> {
        if let Some(error) = error {
            if error.contains("不认识的操作") {
                self.gone = true;
            }
            return Vec::new();
        }
        let Some(reply) = json.and_then(|json| serde_json::from_str::<Reply>(json).ok()) else {
            return Vec::new();
        };
        let mut open: Vec<Record> = reply
            .approvals
            .into_iter()
            .filter(|a| a.status == "pending" && parse_utc(&a.expires).is_some_and(|end| end > now))
            .collect();
        open.sort_by(|a, b| (&a.created, &a.id).cmp(&(&b.created, &b.id)));
        self.pending = !open.is_empty();
        open.into_iter()
            .map(|a| {
                let mut alert = Alert::new(0, AlertKind::Request, clip(body(&a)));
                alert.open = Some(a.session);
                (format!("{KEY_PREFIX}{}", a.id), alert)
            })
            .collect()
    }

    /// 旧 hubd 不认 `Agents`。
    pub(crate) fn unsupported(&mut self) {
        self.gone = true;
    }

    /// 重连了：服务器可能已经升级，旧版的标记清掉；读的时间重新算。
    pub(crate) fn reconnected(&mut self) {
        self.gone = false;
        self.asked = None;
    }
}

/// “等你批准：Antigravity 要在电脑上执行 git push”（同界面的 `pendingText`）。
fn body(a: &Record) -> String {
    let what = if a.what.chars().count() > WHAT_MAX {
        format!("{}…", a.what.chars().take(WHAT_MAX).collect::<String>())
    } else {
        a.what.clone()
    };
    let place = if a.place == "box" {
        "在服务器的沙箱里做"
    } else {
        "在电脑上执行"
    };
    let kind = a.agent.rsplit('/').next().unwrap_or_default();
    format!("等你批准：{} 要{place} {what}", agent_name(kind))
}

/// 智能体的显示名（同界面 `agents.ts` 的 `agentName`：codex 叫 ChatGPT，别名照种类，别的种类原样）。
fn agent_name(kind: &str) -> String {
    let kind = match kind.to_lowercase().as_str() {
        "gemini" | "反重力" | "agy" => "antigravity".to_string(),
        "chatgpt" => "codex".to_string(),
        _ => kind.to_string(),
    };
    match kind.as_str() {
        "codex" => "ChatGPT".to_string(),
        "grok" => "Grok".to_string(),
        "antigravity" => "Antigravity".to_string(),
        _ => kind,
    }
}

/// `cc-agents hub approvals` 的输出：只取要用的字段，别的不管（字段多了少了都不至于整份读不出）。
#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    approvals: Vec<Record>,
}

#[derive(Deserialize)]
struct Record {
    id: String,
    #[serde(default)]
    created: String,
    #[serde(default)]
    expires: String,
    #[serde(default)]
    status: String,
    /// `<设备>/<种类>`（服务器上的是 `server/<种类>`）。
    #[serde(default)]
    agent: String,
    /// cchub 的会话；不是对话里派的是空串。
    #[serde(default)]
    session: String,
    /// `device` 项目那台电脑上（经 pcrun），`box` 服务器的沙箱里。
    #[serde(default, rename = "where")]
    place: String,
    #[serde(default)]
    what: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const NOW: &str = "2026-12-16T06:25:00Z";

    fn now() -> u64 {
        parse_utc(NOW).unwrap()
    }

    fn approval(id: &str, extra: Value) -> Value {
        let mut rec = json!({
            "id": id, "created": "2026-12-16T06:21:30Z", "expires": "2026-12-16T06:31:30Z", "status": "pending",
            "agent": "server/antigravity", "run": "20261216-062005-7d1f0b", "session": "s1", "project": "",
            "where": "device", "what": "git push origin main", "why": "往外发东西", "category": "", "by": "", "decided_at": "",
        });
        for (k, v) in extra.as_object().unwrap() {
            rec[k] = v.clone();
        }
        rec
    }

    fn list(items: &[Value]) -> String {
        json!({ "version": 1, "approvals": items }).to_string()
    }

    fn keys(alerts: &[(String, Alert)]) -> Vec<&str> {
        alerts.iter().map(|(key, _)| key.as_str()).collect()
    }

    #[test]
    fn is_exec_matches_dispatch_and_talk_tool_calls_only() {
        let call = |command: &str| {
            json!({ "type": "assistant", "message": { "content": [
                { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": command } }
            ] } })
            .to_string()
        };
        assert!(is_exec(&call(
            "cd /mnt/laptop/d/demo && cc-exec run antigravity .cc/t.md"
        )));
        assert!(is_exec(&call("cc-exec ask auto /tmp/q.md --follow t-1")));
        assert!(!is_exec(&call("cc-exec runs")), "看派活记录不算");
        assert!(!is_exec(&call("cc-exec detect")));
        let text = json!({ "type": "assistant", "message": { "content": [
            { "type": "text", "text": "下一步用 cc-exec run antigravity 派活" }
        ] } })
        .to_string();
        assert!(!is_exec(&text), "只在话里提到不算");
    }

    #[test]
    fn polls_every_interval_only_while_collab_is_active() {
        let mut a = Approvals::default();
        let t0 = Instant::now();
        assert!(!a.due(t0), "没见过派活、讨论不读");
        a.saw_exec(t0);
        assert!(a.due(t0));
        assert!(!a.due(t0 + POLL / 2), "间隔没到");
        assert!(a.due(t0 + POLL));
        assert!(
            !a.due(t0 + ACTIVE + Duration::from_secs(1)),
            "好久没见派活、也没有等你点的就停"
        );
        a.saw_exec(t0 + ACTIVE + Duration::from_secs(2));
        assert!(
            a.due(t0 + ACTIVE + Duration::from_secs(2)),
            "又见到就接着读"
        );
    }

    #[test]
    fn running_sessions_that_dispatched_keep_polling_while_the_list_is_fresh() {
        let mut a = Approvals::default();
        let t0 = Instant::now();
        a.running(t0, true);
        assert!(
            a.due(t0),
            "派过活的会话还在跑：读（历史里的派活、跑了很久的派活靠它）"
        );
        assert!(a.due(t0 + POLL));
        assert!(!a.due(t0 + RUNNING_FRESH + POLL), "列表旧了就不算");
        a.running(t0 + ACTIVE, true);
        a.running(t0 + ACTIVE + Duration::from_secs(1), false);
        assert!(
            !a.due(t0 + ACTIVE + Duration::from_secs(1)),
            "新列表里那个会话不跑了：停"
        );
    }

    #[test]
    fn open_requests_keep_polling_after_the_active_window() {
        let mut a = Approvals::default();
        let t0 = Instant::now();
        a.saw_exec(t0);
        assert!(a.due(t0));
        a.reply(Some(&list(&[approval("a-1", json!({}))])), None, now());
        let late = t0 + ACTIVE + Duration::from_secs(30);
        assert!(a.due(late), "还有等你点的就接着读");
        a.reply(Some(&list(&[])), None, now());
        assert!(!a.due(late + POLL), "都定了就停");
    }

    #[test]
    fn alerts_each_open_request_with_its_own_key_and_session() {
        let mut a = Approvals::default();
        let got = a.reply(
            Some(&list(&[
                approval(
                    "a-2",
                    json!({ "created": "2026-12-16T06:22:00Z", "session": "s2" }),
                ),
                approval("a-1", json!({})),
                approval("a-3", json!({ "status": "allowed", "by": "ui" })),
                approval("a-4", json!({ "expires": "2026-12-16T06:24:59Z" })),
            ])),
            None,
            now(),
        );
        assert_eq!(
            keys(&got),
            ["!approval:a-1", "!approval:a-2"],
            "只弹等你点、没过期的，早的在前"
        );
        let (_, alert) = &got[0];
        assert_eq!(alert.kind, AlertKind::Request);
        assert_eq!(
            alert.body,
            "等你批准：Antigravity 要在电脑上执行 git push origin main"
        );
        assert_eq!(alert.open.as_deref(), Some("s1"));
        assert_eq!(got[1].1.open.as_deref(), Some("s2"));
    }

    #[test]
    fn body_says_where_and_who_and_clips_long_commands() {
        let mut a = Approvals::default();
        let long = "x".repeat(70);
        let got = a.reply(
            Some(&list(&[
                approval("a-1", json!({ "where": "box", "what": "curl -sS https://example.com" })),
                approval("a-2", json!({ "created": "2026-12-16T06:22:00Z", "agent": "laptop/codex", "what": long })),
            ])),
            None,
            now(),
        );
        assert_eq!(
            got[0].1.body,
            "等你批准：Antigravity 要在服务器的沙箱里做 curl -sS https://example.com"
        );
        assert_eq!(
            got[1].1.body,
            format!("等你批准：ChatGPT 要在电脑上执行 {}…", "x".repeat(60))
        );
    }

    #[test]
    fn old_cc_agents_or_hubd_stop_polling_until_reconnect() {
        let mut a = Approvals::default();
        let t0 = Instant::now();
        a.saw_exec(t0);
        assert!(a
            .reply(None, Some("cc-agents: 不认识的操作：approvals"), now())
            .is_empty());
        assert!(!a.due(t0), "旧 cc-agents 不认：不再读");
        a.reconnected();
        assert!(a.due(t0), "重连再试");
        a.unsupported();
        assert!(!a.due(t0 + POLL), "旧 hubd 不认 Agents：不再读");
        a.reconnected();
        assert!(a.due(t0 + POLL));
    }

    #[test]
    fn unreadable_replies_alert_nothing() {
        let mut a = Approvals::default();
        assert!(a.reply(Some("不是 JSON"), None, now()).is_empty());
        assert!(a.reply(None, Some("cc-agents: 出错了"), now()).is_empty());
        assert!(a.reply(Some(r#"{"version":1}"#), None, now()).is_empty());
    }
}
