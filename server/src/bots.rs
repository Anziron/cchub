//! bot 对话的目录（`HUBD_BOTS_DIR`，由 bot 服务写；线路上怎么用见 protocol 的 `bots.rs`，样本在 testdata/bots/）：
//!
//! ```text
//! .alive        bot 服务定时碰一下；超过 ALIVE_FOR 没动就算停了（界面提示“消息已收下，恢复后处理”）
//! <bot>/title   显示名，一行
//! <bot>/out     对话日志：只追加的 JSONL；整理时整份换成新文件，身份（origin）跟着变
//! <bot>/in/     收件：hubd 写 <毫秒>-<编号>.json，bot 服务取走
//! ```
//!
//! hubd 只读 `.alive`、`title`、`out`，只写 `in/`；名字以 `.` 开头的（bot 服务自用）不碰，不解析日志正文。
//!
//! 收件（“bot 目录约定 v1”的收件格式，bot 服务照它读，只加不改）：
//! - 文件名 `<收到时的 Unix 毫秒>-<编号>.json`，编号是 `Input.id`（字母、数字、`-`、`_`，最长 64）。
//! - 先写 `in/.<编号>.tmp`、fsync，再改名，最后 fsync 目录：写好才回执，`in/` 里看得见的 `*.json` 都是完整的。
//! - 内容 `{"v":1,"id","at","via":{"login","node"},"line"}`：`at` 是 UTC 时间（秒），`via` 是建连接时认的人
//!   （Tailscale 账号和设备名；只监听回环的实例没有，是空串），`line` 是客户端发来的原文。
//! - `line` 只查三样：一行、JSON 对象、不超过 `INPUT_LINE_MAX`；不合格回执 `invalid`，不写。
//! - 同一个编号只写一次（内存里每个 bot 记最近 256 个，同会话的输入）：hubd 重启后客户端补发的重复由 bot 服务按编号丢掉。

use std::collections::HashMap;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cchub_protocol::{bot_key, valid_bot_name, AckError, BotInfo, Dedupe, INPUT_LINE_MAX};

use crate::session::Written;

/// `.alive` 超过这么久没更新，就算 bot 服务停了。bot 服务每 10 秒碰一次。
pub const ALIVE_FOR: Duration = Duration::from_secs(60);

/// 建连接时认的人，写进每份收件的 `via`。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Via {
    /// Tailscale 账号。
    pub login: String,
    /// 设备名（Tailscale 的 ComputedName）。
    pub node: String,
}

pub struct Bots {
    root: PathBuf,
    /// 每个 bot 最近写过的收件编号；整个写收件的过程都在这把锁里，同一编号不会被两个连接各写一份。
    spooled: Mutex<HashMap<String, Dedupe>>,
}

impl Bots {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            spooled: Mutex::new(HashMap::new()),
        }
    }

    pub fn out_path(&self, name: &str) -> PathBuf {
        self.root.join(name).join("out")
    }

    /// bot 服务在不在：`.alive` 在 `ALIVE_FOR` 之内碰过。
    pub fn alive(&self) -> bool {
        fs::metadata(self.root.join(".alive"))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age <= ALIVE_FOR)
    }

    /// 所有 bot，按键排序：目录名是合法 bot 名的（不以 `.` 开头）。
    pub fn list(&self) -> Vec<BotInfo> {
        let Ok(entries) = fs::read_dir(&self.root) else {
            return Vec::new();
        };
        let running = self.alive();
        let mut bots: Vec<BotInfo> = entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
            .filter_map(|entry| {
                let name = entry.file_name().to_str()?.to_string();
                valid_bot_name(&name).then_some(name)
            })
            .map(|name| {
                let dir = self.root.join(&name);
                let title = fs::read_to_string(dir.join("title"))
                    .ok()
                    .and_then(|text| text.lines().next().map(|line| line.trim().to_string()))
                    .filter(|title| !title.is_empty())
                    .unwrap_or_else(|| name.clone());
                BotInfo {
                    id: bot_key(&name),
                    title,
                    updated: mtime_secs(&dir.join("out")),
                    running,
                }
            })
            .collect();
        bots.sort_by(|a, b| a.id.cmp(&b.id));
        bots
    }

    /// 把一条输入写成收件（格式见文件开头），写好才返回。会写盘、fsync，要放在阻塞线程池里调用。
    pub fn spool(&self, name: &str, id: &str, line: &str, via: &Via) -> Result<Written, AckError> {
        if !valid_bot_name(name) || !valid_bot_name(id) || !is_input_line(line) {
            return Err(AckError::Invalid);
        }
        let folder = self.root.join(name);
        if !folder.is_dir() {
            return Err(AckError::Invalid);
        }
        let mut spooled = self.spooled.lock().unwrap_or_else(|e| e.into_inner());
        if spooled.get(name).is_some_and(|ids| ids.contains(id)) {
            return Ok(Written::Duplicate);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let envelope = serde_json::json!({
            "v": 1,
            "id": id,
            "at": utc_seconds(now.as_secs()),
            "via": {"login": via.login, "node": via.node},
            "line": line,
        });
        write_input(
            &folder.join("in"),
            now.as_millis(),
            id,
            &envelope.to_string(),
        )
        .map_err(|_| AckError::Stalled)?;
        spooled.entry(name.to_string()).or_default().insert(id);
        Ok(Written::Fresh)
    }
}

/// 一行、JSON 对象、不超过 `INPUT_LINE_MAX` 字节。
fn is_input_line(line: &str) -> bool {
    line.len() <= INPUT_LINE_MAX
        && !line.contains('\n')
        && serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(line).is_ok()
}

fn write_input(folder: &Path, millis: u128, id: &str, text: &str) -> io::Result<()> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder)?;
    let tmp = folder.join(format!(".{id}.tmp"));
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, folder.join(format!("{millis}-{id}.json")))?;
    File::open(folder)?.sync_all()
}

fn mtime_secs(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    Some(modified.duration_since(UNIX_EPOCH).ok()?.as_secs())
}

/// Unix 秒 → `2026-12-11T01:00:12Z`（UTC），和对话日志每行的 `at` 一个写法。
fn utc_seconds(secs: u64) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::valid_id;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hubd-bots-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keys_never_collide_with_session_ids() {
        // 会话 ID 只许字母、数字、`-`、`_`：带 `@` 的键永远不是会话。
        for name in ["demo-bot", "_system", "a"] {
            let key = bot_key(name);
            assert!(!valid_id(&key), "{key}");
            assert_eq!(cchub_protocol::bot_name(&key), Some(name));
        }
        assert_eq!(cchub_protocol::bot_name("session-1"), None);
    }

    #[test]
    fn formats_utc_like_the_chat_log() {
        assert_eq!(utc_seconds(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_seconds(1_765_414_812), "2025-12-11T01:00:12Z");
        assert_eq!(utc_seconds(1_709_210_096), "2024-02-29T12:34:56Z");
        assert_eq!(utc_seconds(4_102_444_799), "2099-12-31T23:59:59Z");
    }

    #[test]
    fn checks_only_shape_and_size() {
        assert!(is_input_line(r#"{"kind":"text","text":"第 3 条没用"}"#));
        assert!(is_input_line(r#"{"kind":"不认识的种类也收"}"#));
        for bad in [
            "[1,2]",
            "\"字符串\"",
            "不是 JSON",
            "{\"a\":1}\n{\"b\":2}",
            "",
        ] {
            assert!(!is_input_line(bad), "{bad}");
        }
        let long = format!(r#"{{"text":"{}"}}"#, "x".repeat(INPUT_LINE_MAX));
        assert!(!is_input_line(&long));
    }

    #[test]
    fn spools_once_per_id_and_only_into_existing_bots() {
        let root = temp("spool");
        fs::create_dir_all(root.join("demo-bot")).unwrap();
        let bots = Bots::new(root.clone());
        let via = Via {
            login: "user@example.com".into(),
            node: "laptop".into(),
        };
        let line = r#"{"kind":"text","text":"你好","seen":3}"#;
        assert_eq!(
            bots.spool("demo-bot", "in-1", line, &via),
            Ok(Written::Fresh)
        );
        assert_eq!(
            bots.spool("demo-bot", "in-1", line, &via),
            Ok(Written::Duplicate)
        );
        let files: Vec<_> = fs::read_dir(root.join("demo-bot/in"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .collect();
        assert_eq!(files.len(), 1, "{files:?}");
        assert!(files[0].ends_with("-in-1.json"), "{files:?}");
        let envelope: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("demo-bot/in").join(&files[0])).unwrap())
                .unwrap();
        assert_eq!(envelope["id"], "in-1");
        assert_eq!(envelope["line"], line);
        assert_eq!(envelope["via"]["node"], "laptop");
        for (bot, id) in [("nobody", "in-2"), ("demo-bot", "a/b"), ("../x", "in-3")] {
            assert_eq!(
                bots.spool(bot, id, line, &via),
                Err(AckError::Invalid),
                "{bot} {id}"
            );
        }
        let _ = fs::remove_dir_all(root);
    }
}
