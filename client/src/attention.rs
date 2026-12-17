//! 哪些需要人决定的事件该提醒，通知里写什么。
//!
//! 订阅时 `hubd` 先回 `Attached { live }`：偏移小于 `live` 的是日志里已有的历史。历史里的审批
//! 大多早就处理过了，第一次打开一个会话时不能逐条提醒；但断线期间新来、还没人回答的审批必须提醒。
//! 所以历史里的审批先记下，后面出现同一个 `tool_use_id` 的结果、撤销请求或一轮结束（`result`）就划掉，
//! 回放到 `live` 时还剩下的才提醒。旧版 `hubd` 不发 `Attached`，这时每条都当实时处理。

use cchub_protocol::EventClass;
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::Value;

/// 通知的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlertKind {
    /// 普通审批（运行命令、改文件等）。
    Approval,
    /// 要人回答：提问、方案确认。
    Question,
    /// Claude 用 CLI 自带的 `PushNotification` 叫你（要你动手、它在等）。只提醒实时的。
    Remind,
    /// 一轮正常结束且超过 [`LONG_TURN_MS`]。只提醒实时的。
    Done,
    /// bot 对话里标了要弹的一行（等你批准的卡片、你在等的结果、提醒），见 `bot_alerts.rs`。
    Bot,
    /// 服务器上的智能体等你批准（群聊里的请示卡片），见 `approvals.rs`。
    Request,
}

/// 超过这么久的一轮结束时通知（用户 12-11 定：3 分钟）。
pub const LONG_TURN_MS: u64 = 180_000;

/// 通知正文最多这么多字，多的截掉（Windows、安卓的通知本来也显示不全）。
const MAX_BODY: usize = 120;

/// 一条该弹的通知：日志位置、种类、标题和正文。标题是会话名，这里不知道，由 `subs.rs` 按会话列表填。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alert {
    pub seq: u64,
    pub kind: AlertKind,
    pub title: String,
    pub body: String,
    /// 点开进哪个会话；`None` 是提醒所属的那个（回调的第一个参数）。请示的提醒另有去重的键，要写明会话。
    pub open: Option<String>,
}

impl Alert {
    pub(crate) fn new(seq: u64, kind: AlertKind, body: String) -> Self {
        Self {
            seq,
            kind,
            title: String::new(),
            body,
            open: None,
        }
    }
}

#[derive(Debug, Default)]
pub struct Attention {
    /// 最近一次订阅时的历史边界；`None` 表示 `hubd` 没说（旧版）。
    live: Option<u64>,
    /// 历史里还没看到结果的审批，按偏移排序。
    open: Vec<Open>,
}

#[derive(Debug)]
struct Open {
    alert: Alert,
    request_id: Option<String>,
    tool_use_id: Option<String>,
}

impl Attention {
    /// 先从本机缓存回放：缓存里的都是历史，审批先记下；回放完不能马上提醒（服务器上可能早就回答了），
    /// 等 `hubd` 的 `Attached` 定下边界再按同样的规则判断。
    pub fn from_cache() -> Self {
        Self {
            live: Some(u64::MAX),
            open: Vec::new(),
        }
    }

    /// 收到 `Attached`。`expected` 是客户端当前的接收位置。
    pub fn attached(&mut self, live: u64, expected: u64) -> Vec<Alert> {
        self.live = Some(live);
        self.flush_if_live(expected)
    }

    /// 收到一条新事件；`expected` 是处理完这条之后的接收位置。
    pub fn event(
        &mut self,
        seq: u64,
        class: EventClass,
        payload: &str,
        expected: u64,
    ) -> Vec<Alert> {
        let in_history = self.live.is_some_and(|live| seq < live);
        if !in_history {
            return live_alert(seq, class, payload).into_iter().collect();
        }
        if class.needs_human() {
            let line = parse(payload);
            self.open.push(Open {
                alert: ask_alert(seq, class, payload),
                request_id: line.as_ref().and_then(|l| l.request_id.clone()),
                tool_use_id: line.and_then(|l| l.request?.tool_use_id),
            });
        } else if !self.open.is_empty() {
            self.resolve(payload);
        }
        self.flush_if_live(expected)
    }

    /// 接收位置因 `Skipped` 前进了。
    pub fn advanced(&mut self, expected: u64) -> Vec<Alert> {
        self.flush_if_live(expected)
    }

    /// 结果、撤销和一轮结束会让之前的审批作废，和界面上卡片消失的条件一致。
    fn resolve(&mut self, payload: &str) {
        let Some(line) = parse(payload) else { return };
        match line.kind.as_deref() {
            Some("result") => self.open.clear(),
            Some("control_cancel_request") => {
                let id = line.request_id;
                self.open
                    .retain(|open| id.is_none() || open.request_id != id);
            }
            Some("user") => {
                let Some(Content::Parts(parts)) = line.message.and_then(|m| m.content) else {
                    return;
                };
                for part in parts {
                    if part.tool_use_id.is_some() {
                        self.open
                            .retain(|open| open.tool_use_id != part.tool_use_id);
                    }
                }
            }
            _ => {}
        }
    }

    fn flush_if_live(&mut self, expected: u64) -> Vec<Alert> {
        if self.live.is_none_or(|live| expected < live) {
            return Vec::new();
        }
        self.open.drain(..).map(|open| open.alert).collect()
    }
}

/// 实时收到的一条事件要不要提醒：审批、提问，Claude 的提醒，超过 3 分钟的一轮正常结束。
/// 正文只用来写通知，按 `Value` 宽松地取；判断历史审批划没划掉的 [`Line`] 不跟着改，免得哪个字段类型不对让它整行解析失败。
fn live_alert(seq: u64, class: EventClass, payload: &str) -> Option<Alert> {
    if class.needs_human() {
        return Some(ask_alert(seq, class, payload));
    }
    // 先按字面筛：每条实时事件都整行解析太浪费，提醒和一轮结束都少见。
    if !payload.contains("PushNotification") && !payload.contains("\"duration_ms\"") {
        return None;
    }
    let event: Value = serde_json::from_str(payload).ok()?;
    match event.get("type")?.as_str()? {
        // 子任务里的提醒和别的子任务内容一样不单独显示，也不提醒。
        "assistant" if event.get("parent_tool_use_id").is_none_or(Value::is_null) => {
            reminder(seq, &event)
        }
        "result" => finished(seq, &event),
        _ => None,
    }
}

/// 审批和提问的通知，正文按工具写清要做什么。
fn ask_alert(seq: u64, class: EventClass, payload: &str) -> Alert {
    let event: Option<Value> = serde_json::from_str(payload).ok();
    let request = event.as_ref().and_then(|e| e.get("request"));
    let tool = request
        .and_then(|r| r.get("tool_name"))
        .and_then(Value::as_str);
    let input = request.and_then(|r| r.get("input"));
    let text = |key: &str| input.and_then(|i| i.get(key)).and_then(|v| v.as_str());
    let question = input
        .and_then(|i| i.get("questions")?.get(0)?.get("question")?.as_str())
        .map(first_line);
    let body = match (tool, question) {
        (Some("ExitPlanMode"), _) => "方案等你确认".to_string(),
        (Some("AskUserQuestion"), Some(question)) => format!("问你：{question}"),
        (Some("Bash" | "PowerShell"), _) if text("command").is_some() => {
            format!(
                "要运行：{}",
                first_line(text("command").unwrap_or_default())
            )
        }
        (Some("Edit" | "MultiEdit" | "Write" | "NotebookEdit"), _)
            if text("file_path").is_some() =>
        {
            format!("要改：{}", file_name(text("file_path").unwrap_or_default()))
        }
        (Some("WebFetch"), _) if text("url").is_some() => {
            format!("要打开：{}", text("url").unwrap_or_default())
        }
        _ if class == EventClass::Question => "有个问题等你决定".to_string(),
        (Some(name), _) if !name.is_empty() => format!("要你批准：{name}"),
        _ => "有个操作等你批准".to_string(),
    };
    let kind = if class == EventClass::Question {
        AlertKind::Question
    } else {
        AlertKind::Approval
    };
    Alert::new(seq, kind, clip(body))
}

/// 主线程的 `PushNotification`：正文是 Claude 写的原话。
fn reminder(seq: u64, event: &Value) -> Option<Alert> {
    let message = event
        .get("message")?
        .get("content")?
        .as_array()?
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"))
        .filter(|block| block.get("name").and_then(Value::as_str) == Some("PushNotification"))
        .find_map(|block| block.get("input")?.get("message")?.as_str())?
        .trim();
    (!message.is_empty())
        .then(|| Alert::new(seq, AlertKind::Remind, clip(format!("提醒你：{message}"))))
}

/// 一轮正常结束（不是中断、出错），超过 3 分钟：正文是结论第一行。
fn finished(seq: u64, event: &Value) -> Option<Alert> {
    let success = event.get("subtype").and_then(Value::as_str) == Some("success")
        && event.get("is_error").and_then(Value::as_bool) != Some(true);
    let long = event
        .get("duration_ms")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        >= LONG_TURN_MS;
    if !success || !long {
        return None;
    }
    let summary = event
        .get("result")
        .and_then(Value::as_str)
        .map(first_line)
        .unwrap_or_default();
    let body = if summary.is_empty() {
        "完成".to_string()
    } else {
        format!("完成：{summary}")
    };
    Some(Alert::new(seq, AlertKind::Done, clip(body)))
}

/// 第一个非空行。
pub(crate) fn first_line(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
}

/// 路径的最后一段（`/` 或 `\` 分隔）。
fn file_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
}

/// 通知正文截到 [`MAX_BODY`] 个字。
pub(crate) fn clip(text: String) -> String {
    if text.chars().count() <= MAX_BODY {
        return text;
    }
    let mut clipped: String = text.chars().take(MAX_BODY - 1).collect();
    clipped.push('…');
    clipped
}

/// 判断历史审批划没划掉用的信封：只取需要的字段，越少越不容易因为哪个字段类型不对整行解析失败。
#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    request: Option<Request>,
    #[serde(default)]
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Request {
    #[serde(default)]
    tool_use_id: Option<String>,
}

#[derive(Deserialize)]
struct Message {
    #[serde(default)]
    content: Option<Content>,
}

/// 用户消息的 `content` 可能是字符串，也可能是块数组；只有数组里有工具结果。
#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Parts(Vec<Part>),
    Other(#[allow(dead_code)] IgnoredAny),
}

#[derive(Deserialize)]
struct Part {
    #[serde(default)]
    tool_use_id: Option<String>,
}

fn parse(payload: &str) -> Option<Line> {
    serde_json::from_str(payload).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use EventClass::{Approval, Durable, Question};

    const ASK: &str = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","tool_use_id":"t1"}}"#;
    const ASK2: &str = r#"{"type":"control_request","request_id":"r2","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","tool_use_id":"t2","requires_user_interaction":true}}"#;
    const ANSWERED: &str = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#;
    const CANCELLED: &str = r#"{"type":"control_cancel_request","request_id":"r1"}"#;
    const TURN_END: &str = r#"{"type":"result","subtype":"success"}"#;
    const TEXT: &str =
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}"#;

    /// 只看位置和种类。
    fn at(alerts: Vec<Alert>) -> Vec<(u64, AlertKind)> {
        alerts.into_iter().map(|a| (a.seq, a.kind)).collect()
    }

    #[test]
    fn answered_approvals_in_history_are_not_alerted() {
        let mut a = Attention::default();
        assert_eq!(a.attached(300, 0), vec![]);
        assert_eq!(a.event(0, Approval, ASK, 100), vec![]);
        assert_eq!(a.event(100, Durable, ANSWERED, 200), vec![]);
        assert_eq!(a.event(200, Durable, TEXT, 300), vec![]);
    }

    #[test]
    fn turn_end_or_cancel_voids_history_approvals() {
        let mut a = Attention::default();
        a.attached(300, 0);
        a.event(0, Approval, ASK, 100);
        assert_eq!(a.event(100, Durable, TURN_END, 300), vec![]);

        let mut a = Attention::default();
        a.attached(300, 0);
        a.event(0, Approval, ASK, 100);
        assert_eq!(a.event(100, Durable, CANCELLED, 300), vec![]);
    }

    #[test]
    fn history_approval_still_open_at_the_boundary_is_alerted() {
        // 断线期间来的审批，重新订阅时它在历史里，但还没人回答。
        let mut a = Attention::default();
        a.attached(300, 0);
        assert_eq!(a.event(0, Approval, ASK, 100), vec![]);
        assert_eq!(a.event(100, Question, ASK2, 200), vec![]);
        assert_eq!(
            at(a.event(200, Durable, ANSWERED, 300)),
            vec![(100, AlertKind::Question)],
            "t1 已回答，t2 还在等"
        );
    }

    #[test]
    fn skipped_range_reaching_the_boundary_flushes() {
        let mut a = Attention::default();
        a.attached(300, 0);
        a.event(0, Approval, ASK, 100);
        assert_eq!(a.advanced(200), vec![]);
        assert_eq!(at(a.advanced(300)), vec![(0, AlertKind::Approval)]);
    }

    #[test]
    fn reattach_with_nothing_new_flushes_what_was_open() {
        // 回放到一半断线，重连时日志没有新内容：之前记下的审批仍然没人回答。
        let mut a = Attention::default();
        a.attached(500, 0);
        a.event(0, Approval, ASK, 100);
        assert_eq!(at(a.attached(100, 100)), vec![(0, AlertKind::Approval)]);
    }

    #[test]
    fn live_events_alert_immediately() {
        let mut a = Attention::default();
        a.attached(100, 0);
        a.event(0, Durable, TEXT, 100);
        assert_eq!(
            at(a.event(100, Approval, ASK, 200)),
            vec![(100, AlertKind::Approval)]
        );
        assert_eq!(a.event(200, Durable, TEXT, 300), vec![]);
    }

    #[test]
    fn cached_history_waits_for_hubd_before_alerting() {
        // 缓存末尾的审批，服务器上后来回答了：hubd 回的历史里有结果，不提醒。
        let mut a = Attention::from_cache();
        assert_eq!(a.event(0, Approval, ASK, 100), vec![]);
        assert_eq!(a.attached(200, 100), vec![]);
        assert_eq!(a.event(100, Durable, ANSWERED, 200), vec![]);

        // 服务器上没有新内容：还在等人回答，提醒。
        let mut a = Attention::from_cache();
        assert_eq!(a.event(0, Approval, ASK, 100), vec![]);
        assert_eq!(at(a.attached(100, 100)), vec![(0, AlertKind::Approval)]);
    }

    #[test]
    fn without_attached_every_event_counts_as_live() {
        // 旧版 hubd。
        let mut a = Attention::default();
        assert_eq!(
            at(a.event(0, Approval, ASK, 100)),
            vec![(0, AlertKind::Approval)]
        );
    }

    /// 只看位置、种类和正文。
    fn said(alerts: Vec<Alert>) -> Vec<(u64, AlertKind, String)> {
        alerts
            .into_iter()
            .map(|a| (a.seq, a.kind, a.body))
            .collect()
    }

    const PUSH: &str = r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"p1","name":"PushNotification","input":{"message":"请在公司电脑上点“应用修改”"}}]}}"#;
    const SUB_PUSH: &str = r#"{"type":"assistant","parent_tool_use_id":"a1","message":{"content":[{"type":"tool_use","id":"p2","name":"PushNotification","input":{"message":"子任务的提醒"}}]}}"#;
    const LONG_DONE: &str = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":200000,"result":"确认没问题。U4 是 66 个焊点。\n\n另外发现一处……"}"#;
    const SHORT_DONE: &str = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":20000,"result":"好"}"#;
    const LONG_STOPPED: &str = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"duration_ms":400000}"#;

    #[test]
    fn a_live_reminder_alerts_with_its_own_words() {
        let mut a = Attention::default();
        a.attached(100, 0);
        assert_eq!(
            said(a.event(100, Durable, PUSH, 200)),
            vec![(
                100,
                AlertKind::Remind,
                "提醒你：请在公司电脑上点“应用修改”".into()
            )]
        );
    }

    #[test]
    fn reminders_and_finished_turns_in_history_never_alert() {
        let mut a = Attention::default();
        a.attached(300, 0);
        assert_eq!(a.event(0, Durable, PUSH, 100), vec![]);
        assert_eq!(a.event(100, Durable, LONG_DONE, 300), vec![]);
    }

    #[test]
    fn reminders_from_subagents_do_not_alert() {
        let mut a = Attention::default();
        a.attached(0, 0);
        assert_eq!(a.event(0, Durable, SUB_PUSH, 100), vec![]);
    }

    #[test]
    fn only_long_turns_that_finish_normally_alert_with_the_first_line() {
        let mut a = Attention::default();
        a.attached(0, 0);
        assert_eq!(
            said(a.event(0, Durable, LONG_DONE, 100)),
            vec![(
                0,
                AlertKind::Done,
                "完成：确认没问题。U4 是 66 个焊点。".into()
            )]
        );
        assert_eq!(
            a.event(100, Durable, SHORT_DONE, 200),
            vec![],
            "不到 3 分钟"
        );
        assert_eq!(a.event(200, Durable, LONG_STOPPED, 300), vec![], "中断的");
    }

    #[test]
    fn approval_and_question_alerts_say_what_is_asked() {
        let ask = |tool: &str, input: &str| {
            format!(
                r#"{{"type":"control_request","request_id":"r","request":{{"subtype":"can_use_tool","tool_name":"{tool}","input":{input},"tool_use_id":"t"}}}}"#
            )
        };
        let mut a = Attention::default();
        let run = ask("Bash", r#"{"command":"rmdir /work\necho done"}"#);
        let edit = ask("Edit", r#"{"file_path":"/mnt/pc/d/app/src/app.ts"}"#);
        let question = ask(
            "AskUserQuestion",
            r#"{"questions":[{"question":"用哪个颜色？","options":[]}]}"#,
        );
        let plan = ask("ExitPlanMode", r#"{"plan":"……"}"#);
        assert_eq!(
            said(a.event(0, Approval, &run, 1))[0].2,
            "要运行：rmdir /work"
        );
        assert_eq!(said(a.event(1, Approval, &edit, 2))[0].2, "要改：app.ts");
        assert_eq!(
            said(a.event(2, Question, &question, 3))[0].2,
            "问你：用哪个颜色？"
        );
        assert_eq!(said(a.event(3, Question, &plan, 4))[0].2, "方案等你确认");
    }
}
