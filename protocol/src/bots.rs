//! bot 对话：每个 bot 一份只追加的对话日志，`hubd` 跟读它、把你的输入写进它的收件目录。
//!
//! 线路上不加消息类型，沿用会话的 `Attach`、`Input`、`Ack`、`Attached`、`Event`、`Status`，键是 `@` 加 bot 名
//! （`@demo-bot`）。会话 ID 不许带 `@`，两种键撞不上，所以旧端碰不到 bot、不用升 `PROTOCOL_VERSION`。
//! 会话列表 `Sessions` 多一个可选的 `bots`：服务器配了 bot 目录才带，旧客户端忽略它。
//!
//! 日志的每一行是一个 JSON 对象，没有顶层 `type`，所以 `classify` 一律归 `Durable`，不会被跳过。
//! 行格式和收件格式（“bot 目录约定 v1”）的样本在 `testdata/bots/`，由写 bot 的一方（bot 服务）定，只加不改；
//! `hubd` 不解析行的正文，收件只查是一行、是 JSON 对象、不超过 [`INPUT_LINE_MAX`]。

use serde::{Deserialize, Serialize};

/// bot 键的前缀。
pub const BOT_PREFIX: char = '@';

/// 你发给 bot 的一条输入（`Input.line`）最多这么多字节。
pub const INPUT_LINE_MAX: usize = 16 * 1024;

/// bot 名只许字母、数字、`-`、`_`，最长 64：它是 bot 目录的名字，会拼进路径。
pub fn valid_bot_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `@<bot>` 键里的 bot 名；不是 bot 键（会话 ID、名字不合法）时为空。
pub fn bot_name(key: &str) -> Option<&str> {
    key.strip_prefix(BOT_PREFIX)
        .filter(|name| valid_bot_name(name))
}

/// bot 名对应的键。
pub fn bot_key(name: &str) -> String {
    format!("{BOT_PREFIX}{name}")
}

/// 列表里的一个 bot（`Sessions.bots`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct BotInfo {
    /// 订阅用的键，`@` 加 bot 名。
    pub id: String,
    /// 显示名；bot 没写时是 bot 名。
    pub title: String,
    /// 对话日志最后更新时间，Unix 秒；还没有日志时为空。
    #[cfg_attr(feature = "ts", ts(type = "number | null"))]
    pub updated: Option<u64>,
    /// bot 服务在不在运行（它定时碰一下心跳文件）。不在时你发的话照样收下，恢复后处理。
    pub running: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_carry_a_safe_name() {
        assert_eq!(bot_name("@demo-bot"), Some("demo-bot"));
        assert_eq!(bot_name("@_system"), Some("_system"));
        assert_eq!(bot_key("demo-bot"), "@demo-bot");
        for key in [
            "demo-bot",
            "@",
            "@../x",
            "@a/b",
            "@a b",
            "@@a",
            &format!("@{}", "a".repeat(65)),
        ] {
            assert_eq!(bot_name(key), None, "{key}");
        }
    }
}
