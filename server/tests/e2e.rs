//! 完整链路：录制数据 → fake-claude → hubd → 同步核心，不耗 Claude 额度。
#![cfg(unix)]
// 测试里起进程、停单元不受 hubd 热路径规矩的限制（server/clippy.toml）。
#![allow(clippy::disallowed_methods)]

use std::collections::HashSet;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use cchub_protocol::{
    classify, AckError, ClientMsg, EventClass, Frame, Inbound, InboundAction, ServerMsg,
    FEATURE_FORK, PROTOCOL_VERSION,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

const TIMEOUT: Duration = Duration::from_secs(90);
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn recording_in(scenario: &str, name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../testdata/recordings")
        .join(scenario)
        .join(name)
}

fn recording(name: &str) -> PathBuf {
    recording_in("approval", name)
}

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("hubd-e2e-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        // 测试失败时也不留下 fake-claude。
        if let Ok(entries) = std::fs::read_dir(&self.0) {
            for entry in entries.flatten() {
                if let Ok(pid) = std::fs::read_to_string(entry.path().join("pid")) {
                    let _ = std::process::Command::new("kill").arg(pid.trim()).status();
                }
            }
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn spawn_hubd(state: &Path) -> (Child, String) {
    spawn_replay(state, "approval").await
}

async fn spawn_replay(state: &Path, scenario: &str) -> (Child, String) {
    let cmd = format!(
        "{} {} 1",
        env!("CARGO_BIN_EXE_fake-claude"),
        recording_in(scenario, "stream.jsonl").display()
    );
    spawn_hubd_with(state, "direct", &cmd).await
}

async fn spawn_hubd_with(state: &Path, host: &str, cmd: &str) -> (Child, String) {
    spawn_hubd_env(state, host, cmd, &[]).await
}

async fn spawn_hubd_env(
    state: &Path,
    host: &str,
    cmd: &str,
    env: &[(&str, &str)],
) -> (Child, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_hubd"))
        .envs(env.iter().copied())
        .env("HUBD_LISTEN", "127.0.0.1:0")
        .env("HUBD_HOST", host)
        .env("HUBD_STATE_DIR", state)
        .env("HUBD_CLAUDE_CMD", cmd)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();
    let line = lines.next_line().await.unwrap().unwrap();
    let addr = line.rsplit(' ').next().unwrap().to_string();
    (child, addr)
}

async fn connect(addr: &str) -> Socket {
    connect_url(&format!("ws://{addr}/ws?v=1")).await
}

/// 连上后先收 `Hello`，之后才是其他消息。
async fn connect_url(url: &str) -> Socket {
    let mut socket = connect_async(url).await.unwrap().0;
    let first = tokio::time::timeout(TIMEOUT, socket.next())
        .await
        .expect("等待 Hello 超时")
        .expect("连接意外关闭")
        .unwrap();
    let Message::Text(text) = first else {
        panic!("第一帧不是文本：{first:?}");
    };
    let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
    assert!(
        matches!(frame.msg, ServerMsg::Hello { protocol_version, .. } if protocol_version == PROTOCOL_VERSION),
        "第一帧不是 Hello：{text}"
    );
    socket
}

/// 每条输入一个新 id。
fn next_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!("in-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

async fn send(socket: &mut Socket, msg: ClientMsg) {
    let text = serde_json::to_string(&msg).unwrap();
    socket.send(Message::Text(text.into())).await.unwrap();
}

/// 客户端逻辑：把收到的消息交给同步核心，直到 `stop` 对新事件返回真。
async fn read_until(
    socket: &mut Socket,
    inbound: &mut Inbound,
    applied: &mut Vec<String>,
    stop: impl Fn(&str) -> bool,
) {
    let wait = async {
        while let Some(message) = socket.next().await {
            let Message::Text(text) = message.unwrap() else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            if let ServerMsg::Error { message } = &frame.msg {
                panic!("hubd 报错：{message}");
            }
            match inbound.on_message(frame.msg) {
                Some(InboundAction::Apply { payload, .. }) => {
                    applied.push(payload);
                    if stop(applied.last().unwrap()) {
                        return;
                    }
                }
                Some(InboundAction::Resync { after }) => panic!("链路正常时出现缺口：{after}"),
                _ => {}
            }
        }
        panic!("连接意外关闭");
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等待事件超时");
}

fn event_type(line: &str) -> String {
    let value: Value = serde_json::from_str(line).unwrap();
    value["type"].as_str().unwrap_or_default().to_string()
}

fn ids(lines: impl Iterator<Item = String>) -> (HashSet<String>, HashSet<String>, HashSet<String>) {
    let (mut uuids, mut messages, mut tools) = (HashSet::new(), HashSet::new(), HashSet::new());
    for line in lines {
        let value: Value = serde_json::from_str(&line).unwrap();
        let kind = value["type"].as_str().unwrap_or_default();
        if kind != "user" && kind != "assistant" {
            continue;
        }
        if let Some(uuid) = value["uuid"].as_str() {
            uuids.insert(uuid.to_string());
        }
        if let Some(id) = value.pointer("/message/id").and_then(Value::as_str) {
            messages.insert(id.to_string());
        }
        for block in value
            .pointer("/message/content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(id) = block["tool_use_id"].as_str() {
                tools.insert(id.to_string());
            }
        }
    }
    (uuids, messages, tools)
}

/// 会话进程的托管方式：生产用 systemd，测试和没有 systemd 的环境用 direct。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Host {
    Direct,
    Systemd,
}

/// systemd 版要 root（往系统的 systemd 里起单元）和 systemd。服务器上 cc-check 以 root 运行，会直接跑；
/// 不满足时跳过并说明原因。设了 `CCHUB_E2E_SYSTEMD=1`（CI 用 sudo 跑这一项，见 ci.yml）就必须能跑。
fn systemd_ready() -> bool {
    // SAFETY: geteuid 没有参数，不会失败。
    let root = unsafe { libc::geteuid() } == 0;
    let booted = Path::new("/run/systemd/system").is_dir();
    if root && booted {
        return true;
    }
    let why = if root {
        "这台机器没有 systemd"
    } else {
        "不是 root"
    };
    assert!(
        std::env::var_os("CCHUB_E2E_SYSTEMD").is_none(),
        "CCHUB_E2E_SYSTEMD=1 要求跑 systemd 版，但{why}"
    );
    eprintln!("跳过 systemd 版：{why}（CI 用 sudo 跑这一项）");
    false
}

/// 测试结束（包括失败）时停掉 systemd 单元，不在机器上留下进程。
struct Unit(String);

impl Drop for Unit {
    fn drop(&mut self) {
        let _ = std::process::Command::new("systemctl")
            .args(["stop", &self.0])
            .status();
    }
}

/// 会话列表说出旧版会悄悄忽略的功能，界面才敢用：侧边对话要 `fork`（旧版只拼出 `--resume <主对话>`）。
#[tokio::test]
async fn session_list_says_which_silent_features_hubd_supports() {
    let temp = Temp::new("features");
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, ClientMsg::List).await;
    let features = tokio::time::timeout(TIMEOUT, async {
        loop {
            let Message::Text(text) = socket.next().await.expect("连接断开").unwrap() else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            if let ServerMsg::Sessions { features, .. } = frame.msg {
                return features;
            }
        }
    })
    .await
    .expect("等会话列表超时");
    assert_eq!(features, Some(vec![FEATURE_FORK.to_string()]));
    let _ = hubd.kill().await;
}

#[tokio::test]
async fn replay_survives_hubd_kill_and_matches_transcript() {
    survives_hubd_kill(Host::Direct).await;
}

/// 生产用的托管方式。以前只有用真 CLI 的版本（耗额度，标着 ignore，没人跑）。
#[tokio::test]
async fn systemd_replay_survives_hubd_kill_and_matches_transcript() {
    if systemd_ready() {
        survives_hubd_kill(Host::Systemd).await;
    }
}

/// 回放审批场景：等审批时 kill -9 hubd，会话进程必须还活着；新的 hubd 接回后回复审批，
/// 收到的内容要和录制、会话记录一致。
async fn survives_hubd_kill(host: Host) {
    let (kind, dir) = match host {
        Host::Direct => ("direct", "kill"),
        Host::Systemd => ("systemd", "kill-systemd"),
    };
    let temp = Temp::new(dir);
    // systemd 的单元名全机唯一：会话 ID 带上进程号，不和别的测试或正式会话撞名。
    let session = match host {
        Host::Direct => "s1".to_string(),
        Host::Systemd => format!("e2e-{}-kill", std::process::id()),
    };
    let unit = format!("cchub-session-{session}");
    let _cleanup = (host == Host::Systemd).then(|| Unit(unit.clone()));
    // systemd 版套一层 timeout：测试进程被强杀、来不及停单元时，单元最多留 5 分钟。
    let cmd = format!(
        "{}{} {} 1",
        if host == Host::Systemd {
            "timeout 300 "
        } else {
            ""
        },
        env!("CARGO_BIN_EXE_fake-claude"),
        recording("stream.jsonl").display()
    );
    let (mut hubd, addr) = spawn_hubd_with(&temp.0, kind, &cmd).await;
    let mut socket = connect(&addr).await;

    let mut inbound = Inbound::new(0);
    let mut applied = Vec::new();
    send(
        &mut socket,
        ClientMsg::Start {
            session: session.clone(),
            fork: false,
            parent: None,
            title: None,
            prompt: None,
            model: None,
            resume: None,
            cwd: None,
        },
    )
    .await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: session.clone(),
            after: 0,
        },
    )
    .await;
    let user = r#"{"type":"user","message":{"role":"user","content":"go"}}"#;
    send(
        &mut socket,
        ClientMsg::Input {
            session: session.clone(),
            id: next_id(),
            line: user.into(),
        },
    )
    .await;

    read_until(&mut socket, &mut inbound, &mut applied, |line| {
        classify(line) == EventClass::Approval
    })
    .await;

    // hubd 被杀时审批还没回复：进程必须活着，等新的 hubd 接回。
    hubd.kill().await.unwrap();
    hubd.wait().await.unwrap();
    let alive = match host {
        Host::Direct => {
            let pid = std::fs::read_to_string(temp.0.join(&session).join("pid")).unwrap();
            Path::new(&format!("/proc/{}", pid.trim())).exists()
        }
        Host::Systemd => std::process::Command::new("systemctl")
            .args(["is-active", "--quiet", &unit])
            .status()
            .is_ok_and(|status| status.success()),
    };
    assert!(alive, "会话进程随 hubd 退出了（{kind}）");

    let (_hubd, addr) = spawn_hubd_with(&temp.0, kind, &cmd).await;
    let mut socket = connect(&addr).await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: session.clone(),
            after: inbound.expected(),
        },
    )
    .await;

    let request: Value = serde_json::from_str(applied.last().unwrap()).unwrap();
    let reply = serde_json::json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": request["request_id"],
            "response": {"behavior": "allow", "updatedInput": request["request"]["input"]},
        },
    });
    send(
        &mut socket,
        ClientMsg::Input {
            session: session.clone(),
            id: next_id(),
            line: reply.to_string(),
        },
    )
    .await;
    read_until(&mut socket, &mut inbound, &mut applied, |line| {
        event_type(line) == "result"
    })
    .await;

    // 除了可以跳过的逐字片段，收到的内容要和录制逐条一致。
    let stream = std::fs::read_to_string(recording("stream.jsonl")).unwrap();
    let durable = |lines: Vec<String>| -> Vec<String> {
        lines
            .into_iter()
            .filter(|l| classify(l) != EventClass::Partial)
            .collect()
    };
    assert_eq!(
        durable(applied.clone()),
        durable(stream.lines().map(str::to_string).collect())
    );

    // 再和 claude 自己写的会话记录比对。
    let transcript = std::fs::read_to_string(recording("transcript.jsonl")).unwrap();
    let (got_uuids, got_messages, got_tools) = ids(applied.into_iter());
    let (want_uuids, want_messages, want_tools) = ids(transcript.lines().map(str::to_string));
    assert!(!got_uuids.is_empty());
    assert!(
        got_uuids.is_subset(&want_uuids),
        "{got_uuids:?} / {want_uuids:?}"
    );
    assert_eq!(got_messages, want_messages);
    assert_eq!(got_tools, want_tools);

    send(&mut socket, ClientMsg::Stop { session }).await;
}

fn context_switches(pid: u32) -> u64 {
    let mut total = 0;
    for task in std::fs::read_dir(format!("/proc/{pid}/task"))
        .unwrap()
        .flatten()
    {
        let status = std::fs::read_to_string(task.path().join("status")).unwrap_or_default();
        total += status
            .lines()
            .filter(|line| line.contains("ctxt_switches"))
            .filter_map(|line| line.split_whitespace().nth(1)?.parse::<u64>().ok())
            .sum::<u64>();
    }
    total
}

#[tokio::test]
async fn idle_subscription_does_not_poll() {
    let temp = Temp::new("idle");
    let (hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(
        &mut socket,
        ClientMsg::Start {
            session: "s1".into(),
            fork: false,
            parent: None,
            title: None,
            prompt: None,
            model: None,
            resume: None,
            cwd: None,
        },
    )
    .await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: "s1".into(),
            after: 0,
        },
    )
    .await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    let pid = hubd.id().unwrap();
    let before = context_switches(pid);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let woken = context_switches(pid) - before;
    // 100ms 轮询在这段时间至少会醒 30 次。
    assert!(woken < 20, "空闲时被唤醒 {woken} 次");
    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
}

#[tokio::test]
async fn reports_device_online_for_project_dir() {
    let temp = Temp::new("device");
    let project = temp.0.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(
        &mut socket,
        ClientMsg::Start {
            session: "s1".into(),
            fork: false,
            parent: None,
            title: None,
            prompt: None,
            model: None,
            resume: None,
            cwd: Some(project.display().to_string()),
        },
    )
    .await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: "s1".into(),
            after: 0,
        },
    )
    .await;
    let wait = async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
                if let ServerMsg::Device { online } = frame.msg {
                    return online;
                }
            }
        }
    };
    assert!(tokio::time::timeout(TIMEOUT, wait).await.unwrap());
    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
}

/// 老会话的项目目录没挂上（被空闲卸载）：打开会话时 hubd 自己补挂，不等发消息或重选文件夹；
/// 补挂失败时报错带上挂载脚本说的原因。
#[tokio::test]
async fn unmounted_project_is_remounted_when_the_session_is_open() {
    use std::os::unix::fs::PermissionsExt;
    let temp = Temp::new("remount");
    let calls = temp.0.join("calls");
    let script = temp.0.join("cc-workspace");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\necho \"$*\" >> {}\necho '挂载失败：测试设备没开机' >&2\nexit 1\n",
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let project = temp.0.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let cmd = format!(
        "{} {} 1",
        env!("CARGO_BIN_EXE_fake-claude"),
        recording_in("approval", "stream.jsonl").display()
    );
    let env = [("HUBD_WORKSPACE_CMD", script.to_str().unwrap())];
    let (mut hubd, addr) = spawn_hubd_env(&temp.0, "direct", &cmd, &env).await;
    let mut socket = connect(&addr).await;
    let start = |session: &str, cwd: String| ClientMsg::Start {
        session: session.into(),
        fork: false,
        parent: None,
        title: None,
        prompt: None,
        model: None,
        resume: None,
        cwd: Some(cwd),
    };

    // 设备上的目录启动失败：报错里是脚本给的原因，不是笼统的“设备离线”。
    let unique = format!("/mnt/cchub-e2e-{}", std::process::id());
    send(&mut socket, start("s2", format!("{unique}/other"))).await;
    let error = tokio::time::timeout(TIMEOUT, async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
                if let ServerMsg::Error { message } = frame.msg {
                    return message;
                }
            }
        }
    })
    .await
    .unwrap();
    assert!(error.contains("挂载失败：测试设备没开机"), "{error}");

    // 会话在本机目录正常启动并打开，之后把它的目录改成没挂上的设备目录，相当于挂载被卸掉。
    send(&mut socket, start("s1", project.display().to_string())).await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: "s1".into(),
            after: 0,
        },
    )
    .await;
    tokio::time::timeout(TIMEOUT, async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
                if matches!(frame.msg, ServerMsg::Attached { .. }) {
                    return;
                }
            }
        }
    })
    .await
    .unwrap();
    let unmounted = format!("{unique}/project");
    std::fs::write(temp.0.join("s1").join("cwd"), &unmounted).unwrap();
    let expected = format!("ensure {unmounted}");
    let remounted = tokio::time::timeout(TIMEOUT, async {
        loop {
            // 订阅保持着，探测才会继续。
            while let Ok(Some(_)) =
                tokio::time::timeout(Duration::from_millis(200), socket.next()).await
            {}
            let called = std::fs::read_to_string(&calls).unwrap_or_default();
            if called.lines().any(|line| line == expected) {
                return;
            }
        }
    })
    .await;
    assert!(
        remounted.is_ok(),
        "没有补挂：{}",
        std::fs::read_to_string(&calls).unwrap_or_default()
    );
    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
    let _ = hubd.kill().await;
}

#[tokio::test]
async fn failed_start_keeps_cwd_and_rejects_input() {
    let temp = Temp::new("failed-start");
    // 把目录位置占成普通文件，探测会失败，效果和挂载断开相同。
    let project = temp.0.join("project");
    std::fs::write(&project, "").unwrap();
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    let start = |cwd: Option<String>| ClientMsg::Start {
        session: "s1".into(),
        fork: false,
        parent: None,
        title: None,
        prompt: None,
        model: None,
        resume: None,
        cwd,
    };
    let path = project.display().to_string();
    send(&mut socket, start(Some(path.clone()))).await;
    send(
        &mut socket,
        ClientMsg::Input {
            session: "s1".into(),
            id: next_id(),
            line: "不该留下".into(),
        },
    )
    .await;
    // 重试不带目录，也不能退回会话目录启动。
    send(&mut socket, start(None)).await;
    let errors = async {
        let (mut count, mut refused) = (0, false);
        while count < 2 || !refused {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            match frame.msg {
                ServerMsg::Error { message } => {
                    assert!(message.contains("设备离线"), "{message}");
                    count += 1;
                }
                // 进程没起来：输入被拒，没有写进 FIFO 留到下次启动。
                ServerMsg::Ack { error, .. } => {
                    assert_eq!(error, Some(AckError::NotRunning));
                    refused = true;
                }
                _ => {}
            }
        }
    };
    tokio::time::timeout(TIMEOUT, errors).await.unwrap();

    let mut fifo = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(temp.0.join("s1").join("in"))
        .unwrap();
    let error = fifo.read(&mut [0; 64]).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
    drop(fifo);

    // 恢复后不带目录也回到原来的目录。
    std::fs::remove_file(&project).unwrap();
    std::fs::create_dir(&project).unwrap();
    send(&mut socket, start(None)).await;
    send(&mut socket, ClientMsg::List).await;
    let listed = tokio::time::timeout(TIMEOUT, async {
        loop {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            match frame.msg {
                ServerMsg::Sessions { sessions, .. } => {
                    if sessions.iter().all(|session| session.running) {
                        return sessions;
                    }
                    send(&mut socket, ClientMsg::List).await;
                }
                ServerMsg::Error { message } => panic!("hubd 报错：{message}"),
                _ => {}
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(listed[0].cwd.as_deref(), Some(path.as_str()));
    let _ = hubd.kill().await;
}

/// 订阅先回 `Attached`，`live` 是订阅时日志的长度：之前的是历史，之后的是实时。
#[tokio::test]
async fn attach_reports_where_history_ends() {
    let temp = Temp::new("attached");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    let start = ClientMsg::Start {
        session: "s1".into(),
        fork: false,
        parent: None,
        title: None,
        prompt: None,
        model: None,
        resume: None,
        cwd: None,
    };
    send(&mut socket, start).await;
    let attach = ClientMsg::Attach {
        session: "s1".into(),
        after: 0,
    };
    send(&mut socket, attach.clone()).await;
    let user = r#"{"type":"user","message":{"role":"user","content":"go"}}"#;
    let input = ClientMsg::Input {
        session: "s1".into(),
        id: next_id(),
        line: user.into(),
    };
    send(&mut socket, input).await;
    let (mut inbound, mut applied) = (Inbound::new(0), Vec::new());
    // 停在审批上：fake-claude 等回复，日志不再增长。
    read_until(&mut socket, &mut inbound, &mut applied, |line| {
        classify(line) == EventClass::Approval
    })
    .await;
    let length = std::fs::metadata(temp.0.join("s1/out")).unwrap().len();

    let mut other = connect(&addr).await;
    send(&mut other, attach).await;
    let ServerMsg::Attached { live, .. } = session_frame(&mut other, "s1").await else {
        panic!("订阅后的第一条不是 Attached");
    };
    assert_eq!(live, length);
    assert!(length >= inbound.expected());
}

/// 下一条属于这个会话的消息（跳过别的会话和不带会话的）。
async fn session_frame(socket: &mut Socket, session: &str) -> ServerMsg {
    let wait = async {
        loop {
            if let Message::Text(text) = socket.next().await.expect("连接断开").unwrap() {
                let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
                if frame.session.as_deref() == Some(session) {
                    return frame.msg;
                }
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等待会话消息超时")
}

/// 订阅一次，返回 `Attached` 里的 `(live, origin)`。
async fn attach_once(socket: &mut Socket, session: &str, after: u64) -> (u64, Option<String>) {
    let attach = ClientMsg::Attach {
        session: session.into(),
        after,
    };
    send(socket, attach).await;
    loop {
        match session_frame(socket, session).await {
            ServerMsg::Attached { live, origin } => return (live, origin),
            ServerMsg::Error { message } => panic!("hubd 报错：{message}"),
            _ => {}
        }
    }
}

/// 偏移超出日志末尾：先回带身份的 `Attached`，客户端靠身份和长度判断接不接得上（本机缓存），再报错。
#[tokio::test]
async fn attach_beyond_log_end_reports_error() {
    let temp = Temp::new("beyond");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: "s1".into(),
            after: 999,
        },
    )
    .await;
    let ServerMsg::Attached { live, origin } = session_frame(&mut socket, "s1").await else {
        panic!("第一条不是 Attached");
    };
    assert!(live < 999, "live = {live}");
    assert!(origin.is_some(), "ext4 上应该取得到 out 的身份");
    assert!(matches!(
        session_frame(&mut socket, "s1").await,
        ServerMsg::Error { .. }
    ));
    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
}

/// `Attached` 带 `out` 的身份：同一个文件每次一样；会话目录被清理后同一 ID 重建，`out` 从头写，身份就变了，
/// 客户端据此丢掉本机缓存，而不是把旧偏移接到新文件上。
#[tokio::test]
async fn attached_origin_changes_when_the_session_dir_is_recreated() {
    let temp = Temp::new("origin");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    let (_, first) = attach_once(&mut socket, "s1", 0).await;
    let (_, again) = attach_once(&mut socket, "s1", 0).await;
    assert!(first.is_some(), "ext4 上应该取得到 out 的身份");
    assert_eq!(first, again);

    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
    // 等进程退出再删目录（`hubd` 清理时也只删不在跑的会话）；没被回收的僵尸进程算已退出。
    let alive = |pid: &str| {
        std::fs::read_to_string(format!("/proc/{}/stat", pid.trim()))
            .is_ok_and(|stat| !stat.rsplit(')').next().unwrap_or("").starts_with(" Z"))
    };
    let wait = async {
        while std::fs::read_to_string(temp.0.join("s1/pid")).is_ok_and(|pid| alive(&pid)) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(TIMEOUT, wait).await.unwrap();
    std::fs::remove_dir_all(temp.0.join("s1")).unwrap();

    // 旧连接上的跟读读不到被删的文件会报错，换一条连接看重建后的。
    let mut fresh = connect(&addr).await;
    send(&mut fresh, start_plain("s1")).await;
    let (_, rebuilt) = attach_once(&mut fresh, "s1", 0).await;
    assert!(rebuilt.is_some());
    assert_ne!(rebuilt, first);
    send(
        &mut fresh,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
}

#[tokio::test]
async fn tailscale_listen_requires_allowed_users() {
    let status = Command::new(env!("CARGO_BIN_EXE_hubd"))
        .env("HUBD_LISTEN", "100.64.0.1:0")
        .stderr(Stdio::null())
        .status()
        .await
        .unwrap();
    assert!(!status.success());
}

/// 回放一个场景：遇到需要人介入的事件就回答，全部走完后和录制、`.jsonl` 比对。
async fn replay_scenario(scenario: &str, expected: EventClass) {
    let temp = Temp::new(scenario);
    let (_hubd, addr) = spawn_replay(&temp.0, scenario).await;
    let mut socket = connect(&addr).await;
    let session = "s1".to_string();
    let mut inbound = Inbound::new(0);
    let mut applied = Vec::new();
    send(
        &mut socket,
        ClientMsg::Start {
            session: session.clone(),
            fork: false,
            parent: None,
            title: None,
            prompt: None,
            model: None,
            resume: None,
            cwd: None,
        },
    )
    .await;
    send(
        &mut socket,
        ClientMsg::Attach {
            session: session.clone(),
            after: 0,
        },
    )
    .await;
    let user = r#"{"type":"user","message":{"role":"user","content":"go"}}"#;
    send(
        &mut socket,
        ClientMsg::Input {
            session: session.clone(),
            id: next_id(),
            line: user.into(),
        },
    )
    .await;

    let mut interventions = Vec::new();
    loop {
        read_until(&mut socket, &mut inbound, &mut applied, |line| {
            classify(line).needs_human() || event_type(line) == "result"
        })
        .await;
        let last = applied.last().unwrap().clone();
        if event_type(&last) == "result" {
            break;
        }
        interventions.push(classify(&last));
        let request: Value = serde_json::from_str(&last).unwrap();
        let reply = serde_json::json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request["request_id"],
                "response": {"behavior": "allow", "updatedInput": request["request"]["input"]},
            },
        });
        send(
            &mut socket,
            ClientMsg::Input {
                session: session.clone(),
                id: next_id(),
                line: reply.to_string(),
            },
        )
        .await;
        if scenario == "interrupt" {
            let interrupt = serde_json::json!({
                "type": "control_request",
                "request_id": "interrupt-1",
                "request": {"subtype": "interrupt"},
            });
            send(
                &mut socket,
                ClientMsg::Input {
                    session: session.clone(),
                    id: next_id(),
                    line: interrupt.to_string(),
                },
            )
            .await;
        }
    }
    assert!(interventions.contains(&expected), "{interventions:?}");

    let stream = std::fs::read_to_string(recording_in(scenario, "stream.jsonl")).unwrap();
    let durable = |lines: Vec<String>| -> Vec<String> {
        lines
            .into_iter()
            .filter(|l| classify(l) != EventClass::Partial)
            .collect()
    };
    assert_eq!(
        durable(applied.clone()),
        durable(stream.lines().map(str::to_string).collect())
    );

    let transcript = std::fs::read_to_string(recording_in(scenario, "transcript.jsonl")).unwrap();
    let (got_uuids, got_messages, got_tools) = ids(applied.into_iter());
    let (want_uuids, want_messages, want_tools) = ids(transcript.lines().map(str::to_string));
    assert!(
        got_uuids.is_subset(&want_uuids),
        "{got_uuids:?} / {want_uuids:?}"
    );
    assert_eq!(got_messages, want_messages);
    assert_eq!(got_tools, want_tools);
    send(&mut socket, ClientMsg::Stop { session }).await;
}

#[tokio::test]
async fn replays_question() {
    replay_scenario("question", EventClass::Question).await;
}

#[tokio::test]
async fn replays_plan_approval() {
    replay_scenario("plan", EventClass::Question).await;
}

#[tokio::test]
async fn replays_interrupt() {
    replay_scenario("interrupt", EventClass::Approval).await;
}

#[tokio::test]
async fn lists_started_sessions_with_title_and_memory() {
    let temp = Temp::new("list");
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(
        &mut socket,
        ClientMsg::Start {
            session: "s1".into(),
            fork: false,
            parent: None,
            title: Some("修登录".into()),
            prompt: None,
            model: None,
            resume: None,
            cwd: None,
        },
    )
    .await;
    send(&mut socket, ClientMsg::List).await;

    let listed = tokio::time::timeout(TIMEOUT, async {
        loop {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            if let Ok(Frame {
                msg:
                    ServerMsg::Sessions {
                        sessions,
                        mem_available_mb,
                        ..
                    },
                ..
            }) = serde_json::from_str(text.as_str())
            {
                // 列表不等进程启动完，所以启动前可能看到未运行，再问一次。
                if sessions.iter().all(|session| session.running) {
                    return (sessions, mem_available_mb);
                }
                send(&mut socket, ClientMsg::List).await;
            }
        }
    })
    .await
    .unwrap();

    assert_eq!(listed.0.len(), 1);
    assert_eq!(listed.0[0].title.as_deref(), Some("修登录"));
    assert!(listed.0[0].running);
    assert!(listed.1.is_some());
    let _ = hubd.kill().await;
}

#[tokio::test]
async fn host_load_reports_machine_and_running_sessions() {
    let temp = Temp::new("load");
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    send(&mut socket, ClientMsg::HostLoad).await;

    let load = tokio::time::timeout(TIMEOUT, async {
        loop {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            if let Ok(Frame {
                msg: ServerMsg::HostLoad { load, error },
                ..
            }) = serde_json::from_str(text.as_str())
            {
                let load = load.unwrap_or_else(|| panic!("统计失败：{error:?}"));
                // 不等进程启动完，开始可能还没有这个会话，再问一次。
                if load.sessions.iter().any(|session| session.session == "s1") {
                    return load;
                }
                send(&mut socket, ClientMsg::HostLoad).await;
            }
        }
    })
    .await
    .unwrap();

    assert!(load.cpus >= 1);
    assert!(load.cpu_permille <= 1000);
    assert_eq!(load.load_x100.len(), 3);
    assert!(load.mem_total_mb > 0 && load.mem_available_mb <= load.mem_total_mb);
    assert_eq!(load.sessions.len(), 1);
    // 会话的进程只算在会话里，不出现在“其他进程”。
    let pid: u32 = std::fs::read_to_string(temp.0.join("s1/pid"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(load.others.iter().all(|other| other.pid != pid));
    let _ = hubd.kill().await;
}

#[tokio::test]
async fn devices_come_from_workspace_status_and_are_cached() {
    use std::os::unix::fs::PermissionsExt;
    let temp = Temp::new("devices");
    let calls = temp.0.join("calls");
    let script = temp.0.join("cc-workspace");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\necho \"$1\" >> {}\n[ \"$1\" = status ] || exit 1\nprintf 'pc\\tWindows\\tonline\\nmac\\t\\toffline\\n'\n",
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let cmd = format!(
        "{} {} 1",
        env!("CARGO_BIN_EXE_fake-claude"),
        recording_in("approval", "stream.jsonl").display()
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_hubd"))
        .env("HUBD_LISTEN", "127.0.0.1:0")
        .env("HUBD_HOST", "direct")
        .env("HUBD_STATE_DIR", &temp.0)
        .env("HUBD_CLAUDE_CMD", cmd)
        .env("HUBD_WORKSPACE_CMD", &script)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = lines.next_line().await.unwrap().unwrap();
    let addr = line.rsplit(' ').next().unwrap().to_string();

    // 两条连接各请求一次，命令只该跑一次。
    for _ in 0..2 {
        let mut socket = connect(&addr).await;
        send(&mut socket, ClientMsg::Devices).await;
        let reply = tokio::time::timeout(TIMEOUT, async {
            loop {
                if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                    let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
                    if let ServerMsg::Devices { devices, error } = frame.msg {
                        return (devices, error);
                    }
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(reply.1, None);
        assert_eq!(reply.0.len(), 2);
        assert_eq!(reply.0[0].name, "pc");
        assert_eq!(reply.0[0].os.as_deref(), Some("Windows"));
        assert!(reply.0[0].online);
        assert_eq!(reply.0[1].os, None);
        assert!(!reply.0[1].online);
    }
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "status\n");
}

#[tokio::test]
async fn websocket_with_origin_is_rejected() {
    let temp = Temp::new("origin");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("Origin", "https://evil.example".parse().unwrap());
    let error = connect_async(request).await.expect_err("应该被拒绝");
    assert!(error.to_string().contains("403"), "{error}");
}

#[tokio::test]
async fn invalid_session_id_is_rejected() {
    let temp = Temp::new("id");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    send(
        &mut socket,
        ClientMsg::Start {
            session: "../x".into(),
            fork: false,
            parent: None,
            title: None,
            prompt: None,
            model: None,
            resume: None,
            cwd: None,
        },
    )
    .await;
    let wait = async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap() {
                return serde_json::from_str::<Frame>(text.as_str()).unwrap();
            }
        }
    };
    let frame = tokio::time::timeout(TIMEOUT, wait).await.unwrap();
    assert!(matches!(frame.msg, ServerMsg::Error { .. }));
    assert!(!temp.0.parent().unwrap().join("x").exists());
}

/// 带参数运行 hubd，返回它的输出。带参数时 hubd 不能按环境变量启动：要很快退出，也不能建会话目录。
async fn run_with_args(args: &[&str]) -> std::process::Output {
    let temp = Temp::new(&format!("args-{}", next_id()));
    let state = temp.0.join("state");
    let run = Command::new(env!("CARGO_BIN_EXE_hubd"))
        .args(args)
        .env("HUBD_LISTEN", "127.0.0.1:0")
        .env("HUBD_HOST", "direct")
        .env("HUBD_STATE_DIR", &state)
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(Duration::from_secs(10), run)
        .await
        .unwrap_or_else(|_| panic!("hubd {args:?} 一直不退出：按环境变量启动了"))
        .unwrap();
    assert!(
        !state.exists(),
        "hubd {args:?} 建了会话目录：按环境变量启动了"
    );
    output
}

#[tokio::test]
async fn unknown_arguments_print_usage_instead_of_starting() {
    for args in [&["--bogus"][..], &["start"], &["--version", "--help"]] {
        let output = run_with_args(args).await;
        assert_eq!(output.status.code(), Some(2), "hubd {args:?}");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("用法：hubd"), "hubd {args:?}：{stderr}");
    }
}

#[tokio::test]
async fn help_prints_usage() {
    for flag in ["--help", "-h"] {
        let output = run_with_args(&[flag]).await;
        assert!(output.status.success(), "hubd {flag}");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("用法：hubd"), "hubd {flag}：{stdout}");
    }
}

#[tokio::test]
async fn version_prints_protocol_version() {
    for flag in ["--version", "-V"] {
        let output = run_with_args(&[flag]).await;
        assert!(output.status.success(), "hubd {flag}");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let protocol = format!("协议 {PROTOCOL_VERSION}");
        assert!(
            stdout.starts_with("hubd ") && stdout.contains(&protocol),
            "hubd {flag}：{stdout}"
        );
    }
}

#[tokio::test]
async fn non_loopback_listen_is_refused() {
    let status = Command::new(env!("CARGO_BIN_EXE_hubd"))
        .env("HUBD_LISTEN", "0.0.0.0:0")
        .stderr(Stdio::null())
        .status()
        .await
        .unwrap();
    assert!(!status.success());
}

/// 订阅到 `target`（订阅时 `out` 的长度）为止，返回收到的事件和跳过区间，以及二进制消息的条数。
async fn collect_replay(socket: &mut Socket, target: u64) -> (Vec<(u64, u64, String)>, usize) {
    let mut decoder = cchub_protocol::FrameDecoder::new();
    let mut got = Vec::new();
    let mut binary = 0;
    let wait = async {
        loop {
            let texts = match socket.next().await.unwrap().unwrap() {
                Message::Text(text) => vec![text.to_string()],
                Message::Binary(bytes) => {
                    binary += 1;
                    decoder.decode(&bytes).unwrap()
                }
                _ => continue,
            };
            for text in texts {
                let frame: Frame = serde_json::from_str(&text).unwrap();
                let (seq, next, payload) = match frame.msg {
                    ServerMsg::Event {
                        seq, next, payload, ..
                    } => (seq, next, payload),
                    ServerMsg::Skipped { seq, next } => (seq, next, String::new()),
                    ServerMsg::Error { message } => panic!("hubd 报错：{message}"),
                    _ => continue,
                };
                got.push((seq, next, payload));
                if next >= target {
                    return;
                }
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等待回放超时");
    (got, binary)
}

#[tokio::test]
async fn deflate_connection_replays_the_same_events_in_binary_batches() {
    let temp = Temp::new("deflate");
    // 不启动进程，直接放一份日志：录制重复几遍，再加一行带大块 base64 的（会被省略）。
    let dir = temp.0.join("s1");
    std::fs::create_dir_all(&dir).unwrap();
    let mut out = std::fs::read_to_string(recording("stream.jsonl"))
        .unwrap()
        .repeat(20);
    let blob = "QUJD".repeat(30_000);
    out.push_str(&format!(
        "{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"image\",\"source\":{{\"data\":\"{blob}\"}}}}]}}}}\n"
    ));
    std::fs::write(dir.join("out"), &out).unwrap();
    let target = out.len() as u64;

    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let attach = ClientMsg::Attach {
        session: "s1".into(),
        after: 0,
    };
    let mut plain = connect(&addr).await;
    send(&mut plain, attach.clone()).await;
    let (expected, binary) = collect_replay(&mut plain, target).await;
    assert_eq!(binary, 0, "没要求压缩的连接不能收到二进制消息");

    let mut socket = connect_url(&format!("ws://{addr}/ws?z=deflate&v=1")).await;
    send(&mut socket, attach).await;
    let (got, binary) = collect_replay(&mut socket, target).await;
    assert!(binary > 0, "要求压缩的连接应收到二进制批次");
    assert!(
        binary < got.len(),
        "应该合批：{binary} 条消息 {} 个事件",
        got.len()
    );
    assert_eq!(got, expected);
}

/// 等某条输入的回执。
async fn ack_for(socket: &mut Socket, id: &str) -> Option<AckError> {
    let wait = async {
        loop {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            match frame.msg {
                ServerMsg::Ack { id: got, error } if got == id => return error,
                ServerMsg::Error { message } => panic!("hubd 报错：{message}"),
                _ => {}
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .expect("等待回执超时")
}

fn start_plain(session: &str) -> ClientMsg {
    ClientMsg::Start {
        session: session.into(),
        fork: false,
        parent: None,
        resume: None,
        cwd: None,
        title: None,
        prompt: None,
        model: None,
    }
}

fn input(id: &str, line: &str) -> ClientMsg {
    ClientMsg::Input {
        session: "s1".into(),
        id: id.into(),
        line: line.into(),
    }
}

/// 不带协议版本的旧客户端只收到一条 `Error`，然后连接被关闭。
#[tokio::test]
async fn old_client_is_told_to_upgrade_and_disconnected() {
    let temp = Temp::new("old-client");
    let (_hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect_async(format!("ws://{addr}/ws?z=deflate"))
        .await
        .unwrap()
        .0;
    let first = socket.next().await.unwrap().unwrap();
    let Message::Text(text) = first else {
        panic!("第一帧不是文本：{first:?}");
    };
    let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
    assert!(
        matches!(&frame.msg, ServerMsg::Error { message } if message.contains("客户端版本过旧")),
        "{text}"
    );
    let rest = tokio::time::timeout(TIMEOUT, async {
        while let Some(Ok(message)) = socket.next().await {
            if matches!(message, Message::Text(_) | Message::Binary(_)) {
                panic!("拒绝后还收到了消息：{message:?}");
            }
        }
    });
    rest.await.expect("连接没有关闭");
}

/// 进程不在：输入不写进 FIFO，回执 `not_running`。
#[tokio::test]
async fn input_is_refused_when_process_is_not_running() {
    let temp = Temp::new("not-running");
    let (_hubd, addr) = spawn_hubd_with(&temp.0, "direct", "true").await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    // `true` 马上退出；等它真的不在了再发。
    let pid: i32 = loop {
        if let Ok(pid) = std::fs::read_to_string(temp.0.join("s1/pid")) {
            break pid.trim().parse().unwrap();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    while Path::new(&format!("/proc/{pid}/cmdline")).exists()
        && !std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .unwrap_or_default()
            .contains(") Z")
    {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    send(&mut socket, input("a", r#"{"type":"user"}"#)).await;
    assert_eq!(ack_for(&mut socket, "a").await, Some(AckError::NotRunning));

    let mut fifo = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(temp.0.join("s1").join("in"))
        .unwrap();
    let error = fifo.read(&mut [0; 64]).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
}

/// 正在停进程时，另一条连接发来的输入：不能回执成功、却没人读。等停完再回 `not_running`，客户端会重新拉起再发一次。
#[tokio::test]
async fn input_sent_while_the_process_is_stopping_is_refused() {
    let temp = Temp::new("stop-input");
    // 收到结束信号后不再读输入，过一会儿才退出：真的 claude 收尾时也这样。
    let script = temp.0.join("claude");
    let body = "trap 'touch \"$0.term\"; sleep 1; exit 143' TERM\ntouch \"$0.up\"\nwhile :; do sleep 0.05; done\n";
    write_script(&script, body);
    let (_hubd, addr) = spawn_hubd_with(&temp.0, "direct", script.to_str().unwrap()).await;
    let exists = |name: &str| {
        let path = temp.0.join(name);
        async move {
            while !path.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
    };
    let mut desk = connect(&addr).await;
    let mut phone = connect(&addr).await;
    send(&mut desk, start_plain("s1")).await;
    tokio::time::timeout(TIMEOUT, exists("claude.up"))
        .await
        .expect("进程没起来");
    let stop = ClientMsg::Stop {
        session: "s1".into(),
    };
    send(&mut desk, stop).await;
    tokio::time::timeout(TIMEOUT, exists("claude.term"))
        .await
        .expect("进程没收到结束信号");
    send(&mut phone, input("late", r#"{"type":"user"}"#)).await;
    assert_eq!(
        ack_for(&mut phone, "late").await,
        Some(AckError::NotRunning)
    );
}

/// 同一个 id 重发（含换一条连接补发）只写一次，回执照常是成功。
#[tokio::test]
async fn duplicate_input_is_written_once() {
    let temp = Temp::new("dedupe");
    // `cat` 把读到的输入原样写进日志，日志里出现几次就是写了几次。
    let (_hubd, addr) = spawn_hubd_with(&temp.0, "direct", "cat").await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    let attach = ClientMsg::Attach {
        session: "s1".into(),
        after: 0,
    };
    send(&mut socket, attach.clone()).await;
    let first = r#"{"type":"user","n":1}"#;
    send(&mut socket, input("a", first)).await;
    assert_eq!(ack_for(&mut socket, "a").await, None);
    send(&mut socket, input("a", first)).await;
    assert_eq!(ack_for(&mut socket, "a").await, None);

    let mut other = connect(&addr).await;
    send(&mut other, input("a", first)).await;
    assert_eq!(ack_for(&mut other, "a").await, None);
    let last = r#"{"type":"user","n":2}"#;
    send(&mut other, input("b", last)).await;
    assert_eq!(ack_for(&mut other, "b").await, None);

    send(&mut other, attach).await;
    let mut inbound = Inbound::new(0);
    let mut applied = Vec::new();
    read_until(&mut other, &mut inbound, &mut applied, |line| line == last).await;
    assert_eq!(applied, [first, last]);
}

/// 进程一直不读输入：写满后等超时回执 `stalled`，FIFO 里只有完整的行。
#[tokio::test]
async fn stalled_input_times_out_without_half_lines() {
    let temp = Temp::new("stalled");
    let env = [("HUBD_INPUT_TIMEOUT_MS", "300")];
    let (_hubd, addr) = spawn_hubd_env(&temp.0, "direct", "sleep 600", &env).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("s1")).await;
    let line = format!(r#"{{"type":"user","pad":"{}"}}"#, "z".repeat(200 * 1024));
    let mut written = 0;
    loop {
        let id = format!("big-{written}");
        send(&mut socket, input(&id, &line)).await;
        match ack_for(&mut socket, &id).await {
            None => written += 1,
            Some(error) => {
                assert_eq!(error, AckError::Stalled);
                break;
            }
        }
        assert!(written < 100, "一直写得进去");
    }
    assert!(written > 0);
    // 停掉进程前读出 FIFO：只能有完整的行。
    let mut fifo = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(temp.0.join("s1").join("in"))
        .unwrap();
    let mut data = Vec::new();
    let mut buffer = vec![0; 64 * 1024];
    loop {
        match fifo.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => data.extend_from_slice(&buffer[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(error) => panic!("{error}"),
        }
    }
    assert_eq!(data.len(), written * (line.len() + 1));
    send(
        &mut socket,
        ClientMsg::Stop {
            session: "s1".into(),
        },
    )
    .await;
}

#[tokio::test]
async fn images_reads_pictures_from_one_log_line() {
    let temp = Temp::new("images");
    let dir = temp.0.join("s1");
    std::fs::create_dir_all(&dir).unwrap();
    let first = r#"{"type":"user","message":{"content":"看图"}}"#;
    let image = serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result",
        "tool_use_id":"t1","content":[{"type":"image","source":{"type":"base64",
        "media_type":"image/png","data":"iVBORw0KGgo="}}]}]}});
    std::fs::write(dir.join("out"), format!("{first}\n{image}\n")).unwrap();
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let mut socket = connect(&addr).await;
    let at = first.len() as u64 + 1;
    for seq in [at, 0, at + 1] {
        let session = "s1".to_string();
        send(&mut socket, ClientMsg::Images { session, seq }).await;
    }

    let mut replies = tokio::time::timeout(TIMEOUT, async {
        let mut replies = Vec::new();
        while replies.len() < 3 {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            if let Ok(Frame {
                session,
                msg: ServerMsg::Images { seq, images, error },
            }) = serde_json::from_str(text.as_str())
            {
                assert_eq!(session.as_deref(), Some("s1"));
                replies.push((seq, images, error));
            }
        }
        replies
    })
    .await
    .unwrap();
    replies.sort_by_key(|reply| reply.0);

    // 第一行没有图片；第二行有一张；不是行首的偏移报错。
    assert!(replies[0].1.is_empty() && replies[0].2.is_some());
    assert_eq!(replies[1].1.len(), 1);
    assert_eq!(replies[1].1[0].data, "iVBORw0KGgo=");
    assert_eq!(replies[1].1[0].media_type, "image/png");
    assert_eq!(replies[1].2, None);
    assert!(replies[2].1.is_empty() && replies[2].2.is_some());
    let _ = hubd.kill().await;
}

/// 一下子要几十张图（一轮读了很多图、打开「图片」窗格）：hubd 一个连接一张张处理，内存峰值不随请求数涨。
/// 安装脚本给 hubd 的 `MemoryMax` 是 64M；改之前 40 个请求同时读、同时解析，峰值约 90MB。
#[tokio::test]
async fn many_image_requests_at_once_keep_hubd_memory_bounded() {
    let temp = Temp::new("images-burst");
    let dir = temp.0.join("s1");
    std::fs::create_dir_all(&dir).unwrap();
    // 和服务器上实测最大的图一样大：base64 约 0.67MB，CLI 在 `tool_use_result` 里另存一份，一行约 1.34MB。
    let data = "QUJD".repeat(670_000 / 4);
    let mut out = String::new();
    let mut seqs = Vec::new();
    for i in 0..40 {
        seqs.push(out.len() as u64);
        let line = serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result",
            "tool_use_id":format!("t{i}"),"content":[{"type":"image","source":{"type":"base64",
            "media_type":"image/png","data":data}}]}]},
            "tool_use_result":{"type":"image","file":{"base64":data,"type":"image/png"}}});
        out.push_str(&format!("{line}\n"));
    }
    std::fs::write(dir.join("out"), out).unwrap();
    let (mut hubd, addr) = spawn_hubd(&temp.0).await;
    let pid = hubd.id().unwrap();
    let mut socket = connect(&addr).await;
    for &seq in &seqs {
        let session = "s1".to_string();
        send(&mut socket, ClientMsg::Images { session, seq }).await;
    }

    let answered = tokio::time::timeout(TIMEOUT, async {
        let mut answered = 0;
        while answered < seqs.len() {
            let message = socket.next().await.expect("连接断开").unwrap();
            let Message::Text(text) = message else {
                continue;
            };
            if let Ok(Frame {
                msg: ServerMsg::Images { images, error, .. },
                ..
            }) = serde_json::from_str(text.as_str())
            {
                assert_eq!(error, None);
                assert_eq!(images.len(), 1);
                answered += 1;
            }
        }
        answered
    })
    .await
    .unwrap();
    assert_eq!(answered, 40);

    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).unwrap();
    let peak_kb: u64 = status
        .lines()
        .find_map(|line| line.strip_prefix("VmHWM:"))
        .and_then(|rest| rest.trim().trim_end_matches("kB").trim().parse().ok())
        .unwrap();
    let _ = hubd.kill().await;
    assert!(peak_kb < 40 * 1024, "hubd 内存峰值 {} MB", peak_kb / 1024);
}

/// 写一个可执行的 shell 脚本。
fn write_script(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, format!("#!/bin/sh\n{body}")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// 发一次 `Agents` 请求，等对应 `op` 的回复；超时包住整次等待。
async fn ask_agents(socket: &mut Socket, op: &str, body: &str) -> (Option<String>, Option<String>) {
    send(
        socket,
        ClientMsg::Agents {
            op: op.into(),
            body: body.into(),
        },
    )
    .await;
    tokio::time::timeout(TIMEOUT, async {
        loop {
            let Message::Text(text) = socket.next().await.expect("连接断开").unwrap() else {
                continue;
            };
            let frame: Frame = serde_json::from_str(text.as_str()).unwrap();
            if let ServerMsg::Agents {
                op: reply_op,
                json,
                error,
            } = frame.msg
            {
                assert_eq!(reply_op, op, "回复要带回原来的 op");
                return (json, error);
            }
        }
    })
    .await
    .expect("等待 Agents 回复超时")
}

/// 登记表命令：hubd 不解析输出，原样回；请求体从标准输入、操作名作为最后的参数交给命令。
#[tokio::test]
async fn agents_forwards_body_and_output_verbatim() {
    let temp = Temp::new("agents");
    let stdin_copy = temp.0.join("stdin");
    let args_copy = temp.0.join("args");
    let output = temp.0.join("output.json");
    // 嵌套、中文、顶层 type 键、转义、紧凑和空格混用；末尾只有一个换行（hubd 会去掉首尾空白）。
    let weird = r#"{"type":"error","a":{"b":[1,2,{"c":"x\ny\"zé"}]},"名字":"登记表 \\ 反斜杠","e":[],  "n":null}"#;
    std::fs::write(&output, format!("{weird}\n")).unwrap();
    let script = temp.0.join("agents-cmd");
    write_script(
        &script,
        &format!(
            "cat > {}\nprintf '%s\\n' \"$*\" > {}\ncat {}\n",
            stdin_copy.display(),
            args_copy.display(),
            output.display()
        ),
    );
    let cmd = format!("{} sub", script.display());
    let recording = recording_in("approval", "stream.jsonl");
    let claude = format!(
        "{} {} 1",
        env!("CARGO_BIN_EXE_fake-claude"),
        recording.display()
    );
    let (_hubd, addr) =
        spawn_hubd_env(&temp.0, "direct", &claude, &[("HUBD_AGENTS_CMD", &cmd)]).await;
    let mut socket = connect(&addr).await;

    let body = "{\"type\":\"set\",\"值\":\"a\\\"b\",\n \"n\":[1, 2]}";
    let (json, error) = ask_agents(&mut socket, "session-set", body).await;
    assert_eq!(error, None);
    assert_eq!(json.as_deref(), Some(weird));
    assert_eq!(std::fs::read(&stdin_copy).unwrap(), body.as_bytes());
    assert_eq!(
        std::fs::read_to_string(&args_copy).unwrap(),
        "sub session-set\n"
    );

    // 不带 body 也行：标准输入是空的。
    let (json, error) = ask_agents(&mut socket, "list", "").await;
    assert_eq!((json.as_deref(), error), (Some(weird), None));
    assert_eq!(std::fs::read(&stdin_copy).unwrap(), b"");
}

#[tokio::test]
async fn agents_refuses_bad_op_without_running_the_command() {
    let temp = Temp::new("agents-bad-op");
    let marker = temp.0.join("ran");
    let script = temp.0.join("agents-cmd");
    write_script(
        &script,
        &format!("touch {}\necho '{{}}'\n", marker.display()),
    );
    let (_hubd, addr) = spawn_hubd_env(
        &temp.0,
        "direct",
        "true",
        &[("HUBD_AGENTS_CMD", script.to_str().unwrap())],
    )
    .await;
    let mut socket = connect(&addr).await;
    for op in ["List", "a b", "--help", "x;y", "../x", ""] {
        let (json, error) = ask_agents(&mut socket, op, "{}").await;
        assert_eq!(json, None, "{op}");
        assert!(error.is_some_and(|e| e.contains("操作名不合格")), "{op}");
    }
    assert!(!marker.exists(), "操作名不合格时命令不该被运行");
    // 合格的会运行，证明标记文件的做法有效。
    let (json, _) = ask_agents(&mut socket, "list", "").await;
    assert_eq!(json.as_deref(), Some("{}"));
    assert!(marker.exists());
}

#[tokio::test]
async fn agents_failure_reports_the_last_stderr_line() {
    let temp = Temp::new("agents-fail");
    let script = temp.0.join("agents-cmd");
    write_script(&script, "echo 'cc-agents: 不认识的操作：x' >&2\nexit 1\n");
    let (_hubd, addr) = spawn_hubd_env(
        &temp.0,
        "direct",
        "true",
        &[("HUBD_AGENTS_CMD", script.to_str().unwrap())],
    )
    .await;
    let mut socket = connect(&addr).await;
    let (json, error) = ask_agents(&mut socket, "x", "{}").await;
    assert_eq!(json, None);
    assert_eq!(error.as_deref(), Some("cc-agents: 不认识的操作：x"));
}

#[tokio::test]
async fn agents_command_can_be_disabled() {
    let temp = Temp::new("agents-off");
    let (_hubd, addr) = spawn_hubd_env(&temp.0, "direct", "true", &[("HUBD_AGENTS_CMD", "")]).await;
    let mut socket = connect(&addr).await;
    let (json, error) = ask_agents(&mut socket, "list", "").await;
    assert_eq!(json, None);
    assert_eq!(error.as_deref(), Some("服务器没有配置登记表命令"));
}

/// 会话进程带 `CCHUB_SESSION`，里面的 Claude 才知道自己是哪个会话。
#[tokio::test]
async fn session_process_sees_its_session_id() {
    let temp = Temp::new("session-env");
    let out = temp.0.join("env-out");
    let script = temp.0.join("claude-stub");
    write_script(
        &script,
        &format!("printf '%s' \"$CCHUB_SESSION\" > {}\n", out.display()),
    );
    let (_hubd, addr) = spawn_hubd_with(&temp.0, "direct", script.to_str().unwrap()).await;
    let mut socket = connect(&addr).await;
    send(&mut socket, start_plain("sess-1")).await;
    tokio::time::timeout(TIMEOUT, async {
        while std::fs::read_to_string(&out).ok().as_deref() != Some("sess-1") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("会话进程没有拿到 CCHUB_SESSION");
}
