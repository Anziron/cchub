//! 空闲回收：这一轮已结束、没有后台任务、一段时间没有动静的会话，结束进程释放内存。
//! 下次发消息时客户端用 `--resume` 拉起，对话不丢。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;

use cchub_protocol::turn_finished;

use crate::host::ProcessHost;
use crate::session::Sessions;

/// 判定只看日志末尾，日志再大也不占内存。
const LOG_TAIL: u64 = 1024 * 1024;

/// 结束空闲会话的进程，返回被结束的会话 ID。`now` 是 Unix 秒。
pub fn reclaim(
    sessions: &Sessions,
    host: &dyn ProcessHost,
    idle: Duration,
    now: u64,
) -> Vec<String> {
    let is_idle = |id: &str| {
        let (updated, active) = sessions.last_moves(id);
        quiet_for(updated, active, now, idle)
            && log_tail(&sessions.out_path(id)).is_some_and(|log| turn_finished(&log))
    };
    let mut stopped = Vec::new();
    for session in sessions.list(|id, dir| host.is_running(id, dir)) {
        let id = session.id;
        if !session.running || !is_idle(&id) {
            continue;
        }
        let dir = sessions.dir(&id);
        // 从判定空闲到动手之间，用户可能刚发了言，或者在别处把它停了：占住输入以后再看一次。
        let still = || host.is_running(&id, &dir) && is_idle(&id);
        if sessions.stop_if(&id, still, || host.stop(&id, &dir)) {
            stopped.push(id);
        }
    }
    stopped
}

/// 日志和用户发言都超过 `idle` 没有更新。日志时间未知时不回收。
fn quiet_for(updated: Option<u64>, active: Option<u64>, now: u64, idle: Duration) -> bool {
    let Some(updated) = updated else {
        return false;
    };
    let last = updated.max(active.unwrap_or(0));
    now.saturating_sub(last) >= idle.as_secs()
}

fn log_tail(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(LOG_TAIL)))
        .ok()?;
    let mut bytes = Vec::new();
    file.take(LOG_TAIL).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{mpsc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::host::{Launch, Usage};
    use crate::session::{HeldInput, Written};

    #[test]
    fn quiet_only_when_log_and_user_both_idle() {
        let idle = Duration::from_secs(600);
        assert!(quiet_for(Some(1000), Some(900), 1600, idle));
        assert!(!quiet_for(Some(1000), Some(900), 1599, idle));
        assert!(!quiet_for(Some(1000), Some(1200), 1600, idle), "刚发过言");
        assert!(quiet_for(Some(1000), None, 1600, idle));
        assert!(!quiet_for(None, Some(0), 1600, idle), "日志时间未知");
    }

    /// 假的进程托管：一直在跑，记下停过谁。每次问在不在跑时先调 `asked(第几次)`，测试靠它在两次核对之间插一手。
    struct FakeHost<F> {
        asked: F,
        times: AtomicUsize,
        stopped: Mutex<Vec<String>>,
    }

    impl<F: Fn(usize) + Send + Sync> ProcessHost for FakeHost<F> {
        fn start(
            &self,
            _: &str,
            _: &Path,
            _: &Path,
            _: Launch,
            _: &HeldInput,
        ) -> std::io::Result<()> {
            Ok(())
        }
        fn is_running(&self, _: &str, _: &Path) -> bool {
            (self.asked)(self.times.fetch_add(1, Ordering::SeqCst) + 1);
            true
        }
        fn stop(&self, session: &str, _: &Path) -> std::io::Result<()> {
            self.stopped.lock().unwrap().push(session.to_string());
            Ok(())
        }
        fn usage(&self, _: &str, _: &Path) -> Option<Usage> {
            None
        }
    }

    const IDLE: Duration = Duration::from_secs(600);

    /// 一个一小时没动静的会话（上一轮已结束，没有后台任务），回收一遍，返回停了谁。
    /// `meanwhile` 和回收同时跑。
    fn reclaim_idle_session(
        name: &str,
        asked: impl Fn(&Sessions, usize) + Send + Sync,
        meanwhile: impl FnOnce(&Sessions) + Send,
    ) -> Vec<String> {
        let root = std::env::temp_dir().join(format!("hubd-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sessions = Sessions::new(root.clone());
        sessions.prepare("a").unwrap();
        let mut log = File::create(sessions.out_path("a")).unwrap();
        log.write_all(b"{\"type\":\"result\"}\n").unwrap();
        log.set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        let host = FakeHost {
            asked: |times| asked(&sessions, times),
            times: AtomicUsize::new(0),
            stopped: Mutex::default(),
        };
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        let reclaimed = std::thread::scope(|scope| {
            scope.spawn(|| meanwhile(&sessions));
            reclaim(&sessions, &host, IDLE, now.as_secs())
        });
        assert_eq!(*host.stopped.lock().unwrap(), reclaimed);
        std::fs::remove_dir_all(&root).unwrap();
        reclaimed
    }

    #[test]
    fn reclaims_an_idle_session() {
        assert_eq!(reclaim_idle_session("reclaim", |_, _| (), |_| ()), ["a"]);
    }

    /// 判定空闲之后、动手之前用户发了言：消息已回执成功，进程就不能再停。
    #[test]
    fn keeps_a_session_that_got_a_message_just_before_the_stop() {
        let spoke = |sessions: &Sessions, times| {
            // 第一次是列会话，第二次是占住输入以后的核对。
            if times == 2 {
                sessions.touch_active("a").unwrap();
            }
        };
        let kept = reclaim_idle_session("reclaim-spoke", spoke, |_| ());
        assert_eq!(kept, [] as [&str; 0]);
    }

    /// 用户的消息正在写给进程：不停，也不干等，下一轮再看。
    #[test]
    fn keeps_a_session_that_is_being_written_to() {
        let (writing, on_write) = mpsc::channel();
        let (listed, on_list) = mpsc::channel();
        let (on_write, on_list) = (Mutex::new(on_write), Mutex::new(on_list));
        let asked = |_: &Sessions, times| {
            // 列会话时等到那边占住输入；判定完空闲去动手的时候，它还没写完。
            if times == 1 {
                on_write.lock().unwrap().recv().unwrap();
                listed.send(()).unwrap();
            }
        };
        let write = |sessions: &Sessions| {
            let written = sessions.write_input("a", "1", r#"{"type":"user"}"#, IDLE, || {
                writing.send(()).unwrap();
                on_list.lock().unwrap().recv().unwrap();
                std::thread::sleep(Duration::from_millis(100));
                true
            });
            assert_eq!(written, Ok(Written::Fresh));
        };
        let kept = reclaim_idle_session("reclaim-write", asked, write);
        assert_eq!(kept, [] as [&str; 0]);
    }

    #[test]
    fn reads_only_the_tail_of_the_log() {
        let dir = std::env::temp_dir().join(format!("hubd-idle-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out");
        let filler = "x".repeat(LOG_TAIL as usize);
        std::fs::write(&path, format!("{filler}\n{{\"type\":\"result\"}}\n")).unwrap();
        let log = log_tail(&path).unwrap();
        assert_eq!(log.len() as u64, LOG_TAIL);
        assert!(turn_finished(&log));
        assert!(log_tail(&dir.join("missing")).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
