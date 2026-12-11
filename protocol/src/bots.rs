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

/// 对话日志和收件里的时间（`at`、`expires`）：UTC，精确到秒，如 `2026-12-11T01:00:12Z`。
pub fn format_utc(secs: u64) -> String {
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // 公历日期：Howard Hinnant 的 civil_from_days（从 0000-03-01 起算的 400 年周期）。
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// [`format_utc`] 反过来，得到 Unix 秒。只认这一种写法（bot 服务就这样写）；别的写法、不存在的日期、
/// 1970 年以前的返回空。
pub fn parse_utc(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    let shape = bytes.len() == 20
        && [
            (4, b'-'),
            (7, b'-'),
            (10, b'T'),
            (13, b':'),
            (16, b':'),
            (19, b'Z'),
        ]
        .iter()
        .all(|&(at, sep)| bytes[at] == sep);
    if !shape {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> {
        let digits = text.get(from..to)?;
        digits
            .bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| digits.parse().ok())?
    };
    let (year, month, day) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (hour, minute, second) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let month_days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    let valid = (1..=12).contains(&month)
        && (1..=month_days).contains(&day)
        && hour < 24
        && minute < 60
        && second < 60;
    if !valid {
        return None;
    }
    // days_from_civil，format_utc 里那段的反算。
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400 + hour * 3600 + minute * 60 + second).ok()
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

    #[test]
    fn utc_times_read_and_write_like_the_chat_log() {
        assert_eq!(format_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc(1_765_414_812), "2025-12-11T01:00:12Z");
        assert_eq!(format_utc(1_709_210_096), "2024-02-29T12:34:56Z");
        assert_eq!(format_utc(4_102_444_799), "2099-12-31T23:59:59Z");
        assert_eq!(parse_utc("2026-12-11T01:00:12Z"), Some(1_796_950_812));
        assert_eq!(parse_utc("2024-02-29T23:59:59Z"), Some(1_709_251_199));
        assert_eq!(parse_utc("2000-03-01T00:00:00Z"), Some(951_868_800));
        assert_eq!(parse_utc("1970-01-01T00:00:00Z"), Some(0));
        for bad in [
            "",
            "2026-12-11 01:00:12",
            "2026-12-11T01:00:12",
            "2026-12-11T01:00:12+08:00",
            "2026-13-01T00:00:00Z",
            "2026-02-30T00:00:00Z",
            "2026-12-11T24:00:00Z",
            "1969-12-31T23:59:59Z",
            "2026-1２-11T01:00:12Z",
        ] {
            assert_eq!(parse_utc(bad), None, "{bad}");
        }
    }
}
