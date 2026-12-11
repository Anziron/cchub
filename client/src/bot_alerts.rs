//! bot 对话里哪些行该弹通知、通知里写什么。行格式见 protocol 的 `bots.rs` 和 testdata/bots/（由 bot 服务定）。
//!
//! - 行带 `notify: true` 才弹：等你批准的卡片、你批准后在等的结果、alert 级的提醒，由 bot 服务标。
//! - 静音（最新一行 settings 的 `muted`，所有设备一样）：静音期间写的行不弹，取消静音也不补；静音时历史里的也不弹。
//! - 订阅时 `hubd` 先回 `Attached { live }`，偏移小于 `live` 的是历史。第一次打开、断线重连时历史不能逐条弹，
//!   只弹回放到 `live` 时：还没有状态行、没到期的卡片（还在等你），和 6 小时内的其余行（断线期间的提醒不漏）。
//!   实时的照弹。
//! - 提醒的 `seq` 是行编号 `n`，不是日志位置：bot 服务整理日志时整份换文件，位置变小、`n` 不变。
//!   通知水位（`Notifier`）按它记，换文件后从头重放，弹过的不重弹，新的照弹。

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use cchub_protocol::parse_utc;
use serde::Deserialize;

use crate::attention::{clip, first_line, Alert, AlertKind};

/// 历史里的行只弹这么久以内写的（卡片看到期时间，不看这个）。
const RECENT_SECS: u64 = 6 * 3600;

#[derive(Debug, Default)]
pub struct BotAlerts {
    /// 最近一次订阅时的历史边界。
    live: Option<u64>,
    /// 到目前这一行为止是不是静音。
    muted: bool,
    /// 卡片编号 → 标题：状态行只带编号，通知里要写是哪张卡片。
    cards: HashMap<String, String>,
    /// 历史里待定的提醒，按日志顺序。
    pending: Vec<Pending>,
}

#[derive(Debug)]
enum Pending {
    /// 等你批准的卡片：同编号的状态行来了就划掉（状态行管前面最近一张同编号的卡片），到期了不弹。
    Card {
        alert: Alert,
        card: Option<String>,
        expires: Option<u64>,
    },
    /// 其余的行：只弹 [`RECENT_SECS`] 以内写的。
    Recent { alert: Alert, at: Option<u64> },
}

impl BotAlerts {
    /// 先从本机缓存回放：缓存里的都是历史，等 `hubd` 的 `Attached` 定下边界再判断。
    pub fn from_cache() -> Self {
        Self {
            live: Some(u64::MAX),
            ..Self::default()
        }
    }

    /// 收到 `Attached`。`expected` 是客户端当前的接收位置。
    pub fn attached(&mut self, live: u64, expected: u64) -> Vec<Alert> {
        self.live = Some(live);
        self.flush_if_live(expected)
    }

    /// 收到一行；`expected` 是处理完这一行之后的接收位置。解析不了的行（写了一半被封住的）不管。
    pub fn event(&mut self, seq: u64, payload: &str, expected: u64) -> Vec<Alert> {
        let in_history = self.live.is_some_and(|live| seq < live);
        let Ok(line) = serde_json::from_str::<Line>(payload) else {
            return self.flush_if_live(expected);
        };
        match line.kind.as_str() {
            "settings" => self.muted = line.muted.unwrap_or(false),
            "card" => {
                if let (Some(card), Some(title)) = (&line.card, &line.title) {
                    self.cards.insert(card.clone(), title.clone());
                }
            }
            "card_state" => {
                let open = self
                    .pending
                    .iter()
                    .rposition(|p| matches!(p, Pending::Card { card, .. } if *card == line.card));
                if let Some(index) = open {
                    self.pending.remove(index);
                }
            }
            _ => {}
        }
        let wanted = line.notify && !self.muted;
        if !in_history {
            return wanted.then(|| self.alert(&line)).into_iter().collect();
        }
        if wanted {
            let alert = self.alert(&line);
            self.pending.push(if line.kind == "card" {
                Pending::Card {
                    alert,
                    card: line.card,
                    expires: line.expires.as_deref().and_then(parse_utc),
                }
            } else {
                Pending::Recent {
                    alert,
                    at: line.at.as_deref().and_then(parse_utc),
                }
            });
        }
        self.flush_if_live(expected)
    }

    /// 接收位置因 `Skipped` 前进了（bot 的行都不可跳过，按说不会有）。
    pub fn advanced(&mut self, expected: u64) -> Vec<Alert> {
        self.flush_if_live(expected)
    }

    /// 正文：卡片写“等你批准：标题”；卡片状态写“卡片标题：状态”；其余写“标题：内容第一行”。
    /// 标题（bot 的显示名）这里不知道，由 `subs.rs` 按列表填。
    fn alert(&self, line: &Line) -> Alert {
        let title = shown(line.title.as_deref());
        let text = match line.kind.as_str() {
            "report" => shown(line.result.as_ref().and_then(|r| r.summary.as_deref())),
            _ => shown(line.text.as_deref()),
        };
        let body = match line.kind.as_str() {
            "card" => format!("等你批准：{}", title.unwrap_or("一张卡片")),
            "card_state" => {
                let card = line.card.as_ref().and_then(|card| self.cards.get(card));
                joined(
                    shown(card.map(String::as_str)),
                    text.or(shown(line.state.as_deref())),
                )
            }
            _ => joined(title, text),
        };
        Alert::new(line.n, AlertKind::Bot, clip(body))
    }

    fn flush_if_live(&mut self, expected: u64) -> Vec<Alert> {
        if self.live.is_none_or(|live| expected < live) {
            return Vec::new();
        }
        let pending = std::mem::take(&mut self.pending);
        if self.muted {
            return Vec::new();
        }
        let now = unix_now();
        pending
            .into_iter()
            .filter_map(|pending| match pending {
                Pending::Card { alert, expires, .. } => {
                    expires.is_none_or(|expires| expires > now).then_some(alert)
                }
                Pending::Recent { alert, at } => at
                    .is_some_and(|at| now.saturating_sub(at) <= RECENT_SECS)
                    .then_some(alert),
            })
            .collect()
    }
}

/// 一行里判断要用的键；别的键不管。
#[derive(Deserialize)]
struct Line {
    n: u64,
    kind: String,
    #[serde(default)]
    at: Option<String>,
    #[serde(default)]
    notify: bool,
    #[serde(default)]
    muted: Option<bool>,
    #[serde(default)]
    card: Option<String>,
    #[serde(default)]
    expires: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    state: Option<String>,
    /// 日报的结果（面板的格式），只要摘要。
    #[serde(default)]
    result: Option<Summary>,
}

#[derive(Deserialize)]
struct Summary {
    #[serde(default)]
    summary: Option<String>,
}

/// 通知里用的第一行；空的当没有。
fn shown(text: Option<&str>) -> Option<&str> {
    text.map(first_line).filter(|text| !text.is_empty())
}

/// “标题：内容”，缺一个就只用另一个。
fn joined(title: Option<&str>, text: Option<&str>) -> String {
    match (title, text) {
        (Some(title), Some(text)) => format!("{title}：{text}"),
        (Some(one), None) | (None, Some(one)) => one.to_string(),
        (None, None) => "有新消息".to_string(),
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}
