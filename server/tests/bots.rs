//! bot 对话：hubd 跟读 `HUBD_BOTS_DIR` 里的对话日志、把你的输入写成收件（`server/src/bots.rs`、`follow.rs`）。
//! 测试自己当 bot 服务：往目录里写日志行、碰心跳、看收件；行和收件的样本在 `testdata/bots/`。
#![cfg(unix)]
// 测试里起进程不受 hubd 热路径规矩的限制（server/clippy.toml）。
#![allow(clippy::disallowed_methods)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

use cchub_protocol::{
    AckError, BotInfo, ClientMsg, EventClass, Frame, ServerMsg, PROTOCOL_VERSION,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

const TIMEOUT: Duration = Duration::from_secs(20);
const BOT: &str = "@demo-bot";
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("hubd-bots-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sample(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../testdata/bots")
        .join(name);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("读不了 {}：{e}", path.display()))
}

/// 像 bot 服务那样摆好目录：心跳、显示名、对话日志。返回 bot 目录。
fn bot(root: &Path, log: &str) -> PathBuf {
    let dir = root.join("demo-bot");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("title"), "演示\n").unwrap();
    fs::write(dir.join("out"), log).unwrap();
    fs::write(root.join(".alive"), "").unwrap();
    dir
}

async fn spawn(state: &Path, bots: Option<&Path>) -> (Child, String) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_hubd"));
    command
        .env("HUBD_LISTEN", "127.0.0.1:0")
        .env("HUBD_HOST", "direct")
        .env("HUBD_STATE_DIR", state)
        .env("HUBD_CLAUDE_CMD", "true")
        .env_remove("HUBD_BOTS_DIR")
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    if let Some(bots) = bots {
        command.env("HUBD_BOTS_DIR", bots);
    }
    let mut child = command.spawn().unwrap();
    let stdout = child.stdout.take().unwrap();
    let line = BufReader::new(stdout)
        .lines()
        .next_line()
        .await
        .unwrap()
        .unwrap();
    let addr = line.rsplit(' ').next().unwrap().to_string();
    (child, addr)
}

/// 连上后先收 `Hello`。
async fn connect(addr: &str) -> Socket {
    let mut socket = connect_async(format!("ws://{addr}/ws?v=1"))
        .await
        .unwrap()
        .0;
    let frame = next(&mut socket).await;
    assert!(
        matches!(frame.msg, ServerMsg::Hello { protocol_version, .. } if protocol_version == PROTOCOL_VERSION),
        "第一帧不是 Hello：{frame:?}"
    );
    socket
}

async fn send(socket: &mut Socket, msg: ClientMsg) {
    let text = serde_json::to_string(&msg).unwrap();
    socket.send(Message::Text(text.into())).await.unwrap();
}

/// 下一条文本帧。心跳（Ping）不算：超时管的是整次等待，hubd 每 15 秒一次的心跳续不上它。
async fn next(socket: &mut Socket) -> Frame {
    let wait = async {
        loop {
            let message = socket.next().await.expect("连接意外关闭").unwrap();
            if let Message::Text(text) = message {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等消息超时")
}

/// 一直读到 `pick` 认出想要的那条；别的丢掉。总共最多等 `TIMEOUT`。
async fn wait_for<T>(socket: &mut Socket, mut pick: impl FnMut(&Frame) -> Option<T>) -> T {
    let wait = async {
        loop {
            let frame = next(socket).await;
            if let Some(found) = pick(&frame) {
                return found;
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等不到想要的消息")
}

fn attach(after: u64) -> ClientMsg {
    ClientMsg::Attach {
        session: BOT.into(),
        after,
    }
}

fn input(id: &str, line: &str) -> ClientMsg {
    ClientMsg::Input {
        session: BOT.into(),
        id: id.into(),
        line: line.into(),
    }
}

fn is_bot(frame: &Frame) -> bool {
    frame.session.as_deref() == Some(BOT)
}

/// 读这个 bot 的帧，直到收齐 `[from, until)` 的事件；返回 (seq, class, 原文)。
async fn events(socket: &mut Socket, from: u64, until: u64) -> Vec<(u64, EventClass, String)> {
    tokio::time::timeout(TIMEOUT, collect(socket, from, until))
        .await
        .expect("等不齐事件")
}

async fn collect(socket: &mut Socket, from: u64, until: u64) -> Vec<(u64, EventClass, String)> {
    let mut got = Vec::new();
    let mut at = from;
    while at < until {
        let frame = next(socket).await;
        match frame.msg {
            ServerMsg::Event {
                seq,
                next,
                class,
                payload,
            } if is_bot(&frame) => {
                assert_eq!(seq, at, "事件不连续");
                at = next;
                got.push((seq, class, payload));
            }
            ServerMsg::Skipped { .. } if is_bot(&frame) => panic!("bot 的行不能被跳过"),
            ServerMsg::Error { message } => panic!("hubd 报错：{message}"),
            _ => {}
        }
    }
    got
}

#[tokio::test]
async fn bot_log_follows_like_session_log() {
    let (state, root) = (Temp::new("follow-state"), Temp::new("follow-bots"));
    let log = sample("lines.jsonl");
    let dir = bot(&root.0, &log);
    let (_hubd, addr) = spawn(&state.0, Some(&root.0)).await;
    let mut socket = connect(&addr).await;

    send(&mut socket, ClientMsg::List).await;
    let bots = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Sessions { bots, .. } => Some(bots.clone()),
        _ => None,
    })
    .await;
    let [info]: [BotInfo; 1] = bots
        .expect("配了 bot 目录，列表要带 bots")
        .try_into()
        .unwrap();
    assert_eq!(
        (info.id.as_str(), info.title.as_str(), info.running),
        (BOT, "演示", true)
    );
    assert!(info.updated.is_some());

    send(&mut socket, attach(0)).await;
    let (live, origin) = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Attached { live, origin } if is_bot(f) => Some((*live, origin.clone())),
        _ => None,
    })
    .await;
    assert_eq!(live, log.len() as u64);
    assert!(origin.is_some(), "日志要报身份，客户端缓存靠它");
    let got = events(&mut socket, 0, live).await;
    assert_eq!(
        got.iter()
            .map(|(_, _, p)| format!("{p}\n"))
            .collect::<String>(),
        log
    );
    assert!(
        got.iter()
            .all(|(_, class, _)| *class == EventClass::Durable),
        "bot 的行一律不跳过"
    );

    // bot 服务接着写一行：实时到达。
    let line = r#"{"v":1,"n":29,"at":"2026-12-17T01:00:00Z","kind":"reply","src":"r29","text":"新的一行"}"#;
    let mut out = fs::OpenOptions::new()
        .append(true)
        .open(dir.join("out"))
        .unwrap();
    std::io::Write::write_all(&mut out, format!("{line}\n").as_bytes()).unwrap();
    let got = events(&mut socket, live, live + line.len() as u64 + 1).await;
    assert_eq!(got, vec![(live, EventClass::Durable, line.to_string())]);
}

/// 订阅一份日志并收完，返回 (连接, 订阅时的身份, bot 目录, hubd, 临时目录)。
async fn followed(name: &str) -> (Socket, Option<String>, PathBuf, Child, Temp, Temp) {
    let (state, root) = (
        Temp::new(&format!("{name}-state")),
        Temp::new(&format!("{name}-bots")),
    );
    let dir = bot(&root.0, &sample("lines.jsonl"));
    let (hubd, addr) = spawn(&state.0, Some(&root.0)).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, attach(0)).await;
    let (live, origin) = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Attached { live, origin } if is_bot(f) => Some((*live, origin.clone())),
        _ => None,
    })
    .await;
    events(&mut socket, 0, live).await;
    (socket, origin, dir, hubd, state, root)
}

/// 换文件之后第一条 bot 消息必须是新文件的 `Attached`，之前不能有事件。
async fn reattached(socket: &mut Socket) -> (u64, Option<String>) {
    wait_for(socket, |f| match &f.msg {
        ServerMsg::Attached { live, origin } if is_bot(f) => Some((*live, origin.clone())),
        ServerMsg::Event { .. } if is_bot(f) => panic!("换了文件就不能再按旧偏移发事件"),
        _ => None,
    })
    .await
}

#[tokio::test]
async fn bot_log_rewrite_resends_attached() {
    let (mut socket, origin, dir, _hubd, _state, _root) = followed("rewrite").await;
    // 整理：写新文件再改名换掉（bot 服务的 compact），新文件更短、身份不同。旧文件还有人拿着（比如 bot 服务正在读），
    // 它没被真正删掉，inotify 不报任何事：只能靠 hubd 定时核对发现。
    let _old = fs::File::open(dir.join("out")).unwrap();
    let kept = sample("lines.jsonl").lines().last().unwrap().to_string() + "\n";
    fs::write(dir.join("out.tmp"), &kept).unwrap();
    fs::rename(dir.join("out.tmp"), dir.join("out")).unwrap();
    let (new_live, new_origin) = reattached(&mut socket).await;
    assert_eq!(new_live, kept.len() as u64);
    assert_ne!(new_origin, origin);

    // 客户端从头重订：拿到的是新文件。
    send(&mut socket, attach(0)).await;
    let live = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Attached { live, .. } if is_bot(f) => Some(*live),
        _ => None,
    })
    .await;
    let got = events(&mut socket, 0, live).await;
    assert_eq!(format!("{}\n", got[0].2), kept);
}

#[tokio::test]
async fn bot_log_replaced_file_is_not_read_at_old_offsets() {
    let (mut socket, origin, dir, _hubd, _state, _root) = followed("longer").await;
    // 换上来的新文件比旧的长（整理完马上又写了几行）：旧文件被删时 hubd 醒来读，要认出文件换了，
    // 不能把新文件从旧偏移开始的内容当成后续事件发出去。
    let mut longer = sample("lines.jsonl");
    for n in 0..3 {
        longer.push_str(&format!(
            r#"{{"v":1,"n":{},"at":"2026-12-17T01:00:00Z","kind":"reply","src":"more{n}","text":"整理后又写的"}}"#,
            100 + n
        ));
        longer.push('\n');
    }
    fs::write(dir.join("out.tmp"), &longer).unwrap();
    fs::rename(dir.join("out.tmp"), dir.join("out")).unwrap();
    let (new_live, new_origin) = reattached(&mut socket).await;
    assert_eq!(new_live, longer.len() as u64);
    assert_ne!(new_origin, origin);
}

/// 收件目录里的文件名。
fn spooled(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir.join("in"))
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.file_name().into_string().unwrap())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

async fn ack(socket: &mut Socket, id: &str) -> Option<AckError> {
    wait_for(socket, |f| match &f.msg {
        ServerMsg::Ack { id: got, error } if got == id => Some(*error),
        _ => None,
    })
    .await
}

#[tokio::test]
async fn bot_input_spooled_before_ack() {
    let (state, root) = (Temp::new("spool-state"), Temp::new("spool-bots"));
    let dir = bot(&root.0, "");
    let (_hubd, addr) = spawn(&state.0, Some(&root.0)).await;
    let mut socket = connect(&addr).await;

    let line = r#"{"kind":"action","action":"useless","item":{"n":2,"no":2},"seen":25}"#;
    send(&mut socket, input("in-1", line)).await;
    assert_eq!(ack(&mut socket, "in-1").await, None);
    // 回执到的时候文件已经在收件目录里、是写完的（没有临时文件），格式和样本一样。
    let names = spooled(&dir);
    assert_eq!(names.len(), 1, "{names:?}");
    let schema: Value = serde_json::from_str(&sample("schema.json")).unwrap();
    let file = regex_like(schema["inbox"]["file"].as_str().unwrap(), &names[0]);
    assert_eq!(
        file.as_deref(),
        Some("in-1"),
        "文件名不合约定：{}",
        names[0]
    );
    let envelope: Value =
        serde_json::from_str(&fs::read_to_string(dir.join("in").join(&names[0])).unwrap()).unwrap();
    let sample_envelope: Value =
        serde_json::from_str(sample("inbox.jsonl").lines().next().unwrap()).unwrap();
    let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
    assert_eq!(keys(&envelope), keys(&sample_envelope));
    assert_eq!(envelope["v"], 1);
    assert_eq!(envelope["id"], "in-1");
    assert_eq!(envelope["line"], line);
    // 只监听回环的实例认不出人：账号、设备都是空串（键还在，bot 服务照收）。
    assert_eq!(
        envelope["via"],
        serde_json::json!({"login": "", "node": ""})
    );
    let at = envelope["at"].as_str().unwrap();
    assert!(
        at.len() == 20 && at.ends_with('Z') && at.as_bytes()[10] == b'T',
        "{at}"
    );

    // 同一编号补发（断线重连）：只回执，不再写一份。
    send(&mut socket, input("in-1", line)).await;
    assert_eq!(ack(&mut socket, "in-1").await, None);
    assert_eq!(spooled(&dir).len(), 1);
}

/// 收件文件名约定（schema.json 的 `inbox.file`：`(\d{1,16})-([A-Za-z0-9_-]{1,64})\.json`）：认得就返回编号。
/// 测试不引正则库，按约定逐段核对；约定变了这里跟着变红。
fn regex_like(pattern: &str, name: &str) -> Option<String> {
    assert_eq!(
        pattern, r"(\d{1,16})-([A-Za-z0-9_-]{1,64})\.json",
        "收件文件名的约定变了"
    );
    let stem = name.strip_suffix(".json")?;
    let (millis, id) = stem.split_once('-')?;
    let ok = (1..=16).contains(&millis.len())
        && millis.bytes().all(|b| b.is_ascii_digit())
        && (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then(|| id.to_string())
}

#[tokio::test]
async fn bot_key_rejects_session_ops_and_oversize() {
    let (state, root) = (Temp::new("reject-state"), Temp::new("reject-bots"));
    let dir = bot(&root.0, "");
    let (_hubd, addr) = spawn(&state.0, Some(&root.0)).await;
    let mut socket = connect(&addr).await;

    let start = ClientMsg::Start {
        session: BOT.into(),
        resume: None,
        cwd: None,
        title: None,
        prompt: None,
        model: None,
        fork: false,
        parent: None,
    };
    let stop = ClientMsg::Stop {
        session: BOT.into(),
    };
    let archive = ClientMsg::Archive {
        session: BOT.into(),
        archived: true,
    };
    for msg in [start, stop, archive] {
        send(&mut socket, msg.clone()).await;
        let message = wait_for(&mut socket, |f| match &f.msg {
            ServerMsg::Error { message } if is_bot(f) => Some(message.clone()),
            _ => None,
        })
        .await;
        assert!(message.contains("只能订阅和发消息"), "{msg:?}：{message}");
    }
    send(
        &mut socket,
        ClientMsg::Images {
            session: BOT.into(),
            seq: 0,
        },
    )
    .await;
    let error = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Images { error, .. } if is_bot(f) => Some(error.clone()),
        _ => None,
    })
    .await;
    assert!(error.is_some(), "bot 对话没有图片可取");

    let long = format!(r#"{{"kind":"text","text":"{}"}}"#, "长".repeat(6000));
    let cases = [
        ("big", long.as_str()),
        ("arr", "[1,2]"),
        ("text", "不是 JSON"),
        ("two", "{\"a\":1}\n{\"b\":2}"),
        ("a/b", r#"{"kind":"text","text":"编号带斜杠"}"#),
    ];
    for (id, line) in cases {
        send(&mut socket, input(id, line)).await;
        assert_eq!(ack(&mut socket, id).await, Some(AckError::Invalid), "{id}");
    }
    send(
        &mut socket,
        ClientMsg::Input {
            session: "@demo-nobody".into(),
            id: "x1".into(),
            line: "{}".into(),
        },
    )
    .await;
    assert_eq!(
        ack(&mut socket, "x1").await,
        Some(AckError::Invalid),
        "没有这个 bot"
    );
    assert_eq!(spooled(&dir), Vec::<String>::new());
    assert!(
        !root.0.join("demo-nobody").exists(),
        "不能替不存在的 bot 建目录"
    );
}

#[tokio::test]
async fn bot_service_stopped_is_reported() {
    let (state, root) = (Temp::new("alive-state"), Temp::new("alive-bots"));
    bot(&root.0, "");
    let alive = root.0.join(".alive");
    let old = SystemTime::now() - Duration::from_secs(120);
    fs::File::options()
        .write(true)
        .open(&alive)
        .unwrap()
        .set_modified(old)
        .unwrap();
    let (_hubd, addr) = spawn(&state.0, Some(&root.0)).await;
    let mut socket = connect(&addr).await;

    send(&mut socket, attach(0)).await;
    let status = |f: &Frame| match f.msg {
        ServerMsg::Status { running } if is_bot(f) => Some(running),
        _ => None,
    };
    assert!(
        !wait_for(&mut socket, status).await,
        "心跳两分钟没动：bot 服务停了"
    );
    fs::File::options()
        .write(true)
        .open(&alive)
        .unwrap()
        .set_modified(SystemTime::now())
        .unwrap();
    assert!(
        wait_for(&mut socket, status).await,
        "心跳恢复后 5 秒内报回来"
    );
}

#[tokio::test]
async fn without_bots_dir_there_are_no_bots() {
    let (state, root) = (Temp::new("none-state"), Temp::new("none-bots"));
    bot(&root.0, &sample("lines.jsonl"));
    let (_hubd, addr) = spawn(&state.0, None).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, ClientMsg::List).await;
    let bots = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Sessions { bots, .. } => Some(bots.clone()),
        _ => None,
    })
    .await;
    assert_eq!(bots, None, "没配 bot 目录：列表不带 bots，和以前一样");
    send(&mut socket, attach(0)).await;
    let message = wait_for(&mut socket, |f| match &f.msg {
        ServerMsg::Error { message } if is_bot(f) => Some(message.clone()),
        ServerMsg::Attached { .. } if is_bot(f) => panic!("没配 bot 目录不能订阅"),
        _ => None,
    })
    .await;
    assert!(message.contains("没有配置 bot"), "{message}");
}
