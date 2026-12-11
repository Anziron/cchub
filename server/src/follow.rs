//! 跟读日志：会话的 `out` 和 bot 的对话日志都用它（每个订阅一个任务）。
//!
//! 先建监听再读，订阅期间写入的内容不会漏；先发 `Attached`，再从偏移开始按行发 `Event`。积压时 `Outbound`
//! 跳过逐字片段或暂停读取，内存有上限。日志有变化才读，空闲时只有定时的状态检查；读缓冲只在读的时候才有。
//!
//! 两种目标的区别只在状态检查：
//! - 会话：状态是进程在不在（`Status`），另报项目目录所在设备在不在线（`Device`）。
//! - bot：状态是 bot 服务在不在（`.alive`）。bot 服务整理日志时整份换成新文件：每次醒来和每次状态检查都核对
//!   文件还是不是订阅时那一个，换了就按新文件重发 `Attached`（新的 `origin`）后停下，客户端看到身份变了会清掉
//!   缓存、从头重订。读的时候也核对：不会把新文件的内容按旧文件的偏移发出去。

use std::io::SeekFrom;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cchub_protocol::{Frame, LineSplitter, Outbound, OutboundLimits, ServerMsg};
use futures_util::StreamExt;
use inotify::{Inotify, WatchMask};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::mpsc;
use tokio::task::spawn_blocking;

use crate::device::Subscription;
use crate::session::stat_log;
use crate::ws::App;

const STATUS_EVERY: Duration = Duration::from_secs(5);
const READ_CHUNK: usize = 64 * 1024;

/// 跟读谁的日志。
pub enum Target {
    /// 会话（键就是会话 ID）。
    Session,
    /// bot 对话（键是 `@` 加 bot 名，这里是 bot 名）。
    Bot(String),
}

/// 读的时候发现日志已经不是订阅时那个文件。
const REPLACED: &str = "\u{0}replaced";

/// 从偏移开始跟读 `key` 的日志，直到连接断开、出错或（bot）日志被换掉。
pub async fn follow(
    app: Arc<App>,
    key: String,
    target: Target,
    after: u64,
    tx: mpsc::Sender<Frame>,
) {
    let frame = |msg| Frame {
        session: Some(key.clone()),
        msg,
    };
    let path = match &target {
        Target::Session => app.sessions.out_path(&key),
        Target::Bot(name) => match &app.bots {
            Some(bots) => bots.out_path(name),
            None => return,
        },
    };
    // 先建监听再读，订阅期间写入的内容不会漏。
    let (mut changes, replay_until, origin, inode) = match watch(&path).await {
        Ok(watching) => watching,
        Err(message) => {
            let _ = tx.send(frame(ServerMsg::Error { message })).await;
            return;
        }
    };
    // bot 的日志会被整体换掉：记下订阅时是哪个文件，读和检查时都核对。会话的日志不会被换，不核对。
    let pinned = matches!(target, Target::Bot(_)).then_some(inode);

    // 先于这次订阅的任何事件：告诉客户端历史到哪里为止、日志是哪一个文件。
    let attached = ServerMsg::Attached {
        live: replay_until,
        origin: origin.clone(),
    };
    if tx.send(frame(attached)).await.is_err() {
        return;
    }
    // 偏移超出日志末尾时客户端已经能从 `Attached` 看出接不上（新客户端据此从头重订），这条错误给旧客户端。
    if after > replay_until {
        let message = "日志已被清理，无法从该位置继续".to_string();
        let _ = tx.send(frame(ServerMsg::Error { message })).await;
        return;
    }

    let mut splitter = LineSplitter::new(after);
    let mut queue = Outbound::new(OutboundLimits::default());
    // 订阅时已有的内容是回放：写完整的消息不再需要它的逐字片段。
    queue.set_replay_until(replay_until);
    let mut status = tokio::time::interval(STATUS_EVERY);
    let mut last_running = None;
    let mut device: Option<(PathBuf, Subscription)> = None;

    let mut filled = fill(&path, pinned, &mut splitter, &mut queue).await;
    loop {
        if let Err(message) = filled {
            if message == REPLACED {
                resend_attached(&path, &tx, &frame).await;
            } else {
                let _ = tx.send(frame(ServerMsg::Error { message })).await;
            }
            return;
        }
        filled = tokio::select! {
            permit = tx.reserve(), if !queue.is_empty() => {
                let Ok(permit) = permit else { return };
                let was_full = !queue.wants_more();
                if let Some(msg) = queue.pop() {
                    permit.send(frame(msg));
                }
                // 之前因为队列满暂停了读取，腾出空间后要接着读。
                if was_full && queue.wants_more() {
                    fill(&path, pinned, &mut splitter, &mut queue).await
                } else {
                    Ok(())
                }
            }
            change = changes.next() => {
                if !matches!(change, Some(Ok(_))) {
                    Err("监听日志失败".to_string())
                } else if replaced(&path, pinned).await {
                    Err(REPLACED.to_string())
                } else {
                    fill(&path, pinned, &mut splitter, &mut queue).await
                }
            }
            online = async { device.as_mut().expect("条件已保证").1.changed().await }, if device.is_some() => {
                if let Some(online) = online {
                    if tx.send(frame(ServerMsg::Device { online })).await.is_err() {
                        return;
                    }
                }
                Ok(())
            }
            _ = status.tick() => {
                let running = match &target {
                    Target::Session => {
                        let (host, id) = (app.clone(), key.clone());
                        spawn_blocking(move || host.host.is_running(&id, &host.sessions.dir(&id)))
                            .await
                            .unwrap_or(false)
                    }
                    Target::Bot(_) => app.bots.as_ref().is_some_and(|bots| bots.alive()),
                };
                if last_running != Some(running) {
                    last_running = Some(running);
                    if tx.send(frame(ServerMsg::Status { running })).await.is_err() {
                        return;
                    }
                }
                match &target {
                    Target::Session => {
                        // 项目目录可能在订阅后才记下或变化：每次检查，变了就换订阅。
                        if let Some(cwd) = app.sessions.cwd(&key) {
                            if device.as_ref().is_none_or(|(current, _)| *current != cwd) {
                                let mut subscription = app.probes.subscribe(&cwd);
                                let known = subscription.current();
                                device = Some((cwd, subscription));
                                if let Some(online) = known {
                                    if tx.send(frame(ServerMsg::Device { online })).await.is_err() {
                                        return;
                                    }
                                }
                            }
                        }
                        Ok(())
                    }
                    Target::Bot(_) if replaced(&path, pinned).await => Err(REPLACED.to_string()),
                    Target::Bot(_) => Ok(()),
                }
            }
        };
    }
}

/// 日志被换成了新文件：按新文件发 `Attached`，客户端看到身份变了就从头重订。日志没了（bot 被删）就报错。
async fn resend_attached(
    path: &Path,
    tx: &mpsc::Sender<Frame>,
    frame: &impl Fn(ServerMsg) -> Frame,
) {
    let owned = path.to_path_buf();
    let msg = match spawn_blocking(move || stat_log(&owned)).await {
        Ok(Ok(stat)) => ServerMsg::Attached {
            live: stat.len,
            origin: stat.origin,
        },
        _ => ServerMsg::Error {
            message: "对话日志不见了".to_string(),
        },
    };
    let _ = tx.send(frame(msg)).await;
}

/// 路径上的文件还是不是订阅时那一个（`pinned` 为空表示不核对）。
async fn replaced(path: &Path, pinned: Option<u64>) -> bool {
    let Some(inode) = pinned else {
        return false;
    };
    let owned = path.to_path_buf();
    !matches!(spawn_blocking(move || stat_log(&owned)).await, Ok(Ok(stat)) if stat.inode == inode)
}

/// 返回日志的变化流、订阅时日志的长度（回放边界）、身份和 inode。
async fn watch(
    path: &Path,
) -> Result<(inotify::EventStream<[u8; 1024]>, u64, Option<String>, u64), String> {
    let owned = path.to_path_buf();
    let stat = spawn_blocking(move || stat_log(&owned))
        .await
        .map_err(|error| format!("读取日志失败：{error}"))?
        .map_err(|error| format!("读取日志失败：{error}"))?;
    let failed = |error: std::io::Error| format!("监听日志失败：{error}");
    let inotify = Inotify::init().map_err(failed)?;
    inotify
        .watches()
        .add(path, WatchMask::MODIFY)
        .map_err(failed)?;
    let changes = inotify.into_event_stream([0; 1024]).map_err(failed)?;
    Ok((changes, stat.len, stat.origin, stat.inode))
}

/// 读到队列不想要或读完为止。读缓冲只在这里分配，空闲的订阅不占它。
async fn fill(
    path: &Path,
    pinned: Option<u64>,
    splitter: &mut LineSplitter,
    queue: &mut Outbound,
) -> Result<(), String> {
    let mut buffer = Vec::new();
    while queue.wants_more() {
        if buffer.is_empty() {
            buffer = vec![0; READ_CHUNK];
        }
        let count = read_at(path, pinned, splitter.read_offset(), &mut buffer)
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound if pinned.is_some() => REPLACED.to_string(),
                _ if error.to_string() == REPLACED => REPLACED.to_string(),
                _ => format!("读取日志失败：{error}"),
            })?;
        if count == 0 {
            break;
        }
        for (seq, next, line) in splitter.feed(&buffer[..count]) {
            queue.push(seq, next, line);
        }
    }
    Ok(())
}

async fn read_at(
    path: &Path,
    pinned: Option<u64>,
    offset: u64,
    buffer: &mut [u8],
) -> std::io::Result<usize> {
    let mut file = tokio::fs::File::open(path).await?;
    if let Some(inode) = pinned {
        if file.metadata().await?.ino() != inode {
            return Err(std::io::Error::other(REPLACED));
        }
    }
    file.seek(SeekFrom::Start(offset)).await?;
    file.read(buffer).await
}
