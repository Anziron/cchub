//! `hubd` 和桌面端之间的消息。
//!
//! 序号就是事件在会话 `out` 文件里的字节偏移。`Event` 和 `Skipped` 各覆盖一段连续区间
//! `[seq, next)`，所以客户端能证明没有缺口，`hubd` 重启后也能从偏移接着读。

use serde::{Deserialize, Serialize};

use crate::bots::BotInfo;
use crate::envelope::EventClass;

/// 协议 1 起不兼容旧版（2026-11-19）：客户端连接地址带 `v=1`，`hubd` 第一帧发 `Hello`，
/// 所有输入带 `id` 并有回执。版本不一致时双方都不再收发会话消息，界面提示升级。
pub const PROTOCOL_VERSION: u32 = 1;

/// 会话列表 `Sessions.features` 里的功能名。只登记旧版 `hubd` 会**悄悄忽略**、界面要先确认支持才能用的功能；
/// 新增消息类型不用登记（旧版会回“无法解析消息”，界面照常提示升级）。放在列表里而不是 `Hello`：界面每次打开
/// （含窗口重建、连接还在）都会要列表，`Hello` 只在建连时有一次。
/// `fork`：`Start` 的 `fork` / `parent`（侧边对话）。旧版丢掉这两个字段，只拼出 `--resume <主对话>`，
/// 侧边对话就会写进主对话的记录。
pub const FEATURE_FORK: &str = "fork";

/// 客户端连接地址里表示协议版本的查询参数名。
pub const VERSION_QUERY: &str = "v";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct Health {
    pub version: String,
    pub protocol_version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMsg {
    /// 启动会话对应的进程；已在运行时不做任何事。
    Start {
        session: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume: Option<String>,
        /// 项目目录。省略时用会话目录。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        /// 显示在会话列表里的标题。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// 新会话第一条消息的原文。给出时 `hubd` 在后台概括成标题，替换 `title`。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        /// 启动时用的模型，拼成 `--model`。进程已在运行时忽略（要用 `set_model`）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fork: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
    },
    /// 列出服务器上的会话。
    List,
    /// 订阅会话，从 `after` 偏移开始接收。
    Attach {
        session: String,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        after: u64,
    },
    /// 一行发给 `claude` 的 stream-json。`id` 由客户端生成，`hubd` 按它回 `Ack` 并去重：
    /// 同一个 `id` 重发（如断线重连后补发）只回执，不再写入；`hubd` 重启后可能再写一次，见 `uplink.rs`。
    Input {
        session: String,
        id: String,
        line: String,
    },
    /// 结束会话进程。
    Stop { session: String },
    /// 关闭会话：从侧边栏移走，进程在运行就一起结束；`archived: false` 时恢复。再次 `Start` 也会恢复。
    Archive { session: String, archived: bool },
    /// 重命名会话。之后 `hubd` 不再用第一条消息自动生成的标题覆盖它。
    Rename { session: String, title: String },
    /// 浏览设备目录。省略 `device` 时列设备，省略 `path` 时从设备的起始位置开始。
    Browse {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    /// 挂载设备上的目录，作为工作区。
    Mount { device: String, path: String },
    /// 读取后台任务输出文件的末尾。
    TaskOutput { path: String },
    /// 统计整体用量。`tz_offset` 是客户端时区相对 UTC 往东的分钟数，按它切日期。
    Usage {
        #[serde(default)]
        tz_offset: i32,
    },
    /// 通用的登记表请求（设备 / 智能体配置）。`hubd` 只把 `op` 当最后一个参数、`body` 从标准输入交给
    /// 登记表命令（`HUBD_AGENTS_CMD`，默认 `cc-agents hub`），不解析，原样回命令输出的 JSON（`ServerMsg::Agents`）。
    /// `body` 是请求体 JSON 的原文字符串。
    Agents {
        op: String,
        #[serde(default)]
        body: String,
    },
    /// 读协同面板的选项（执行器、模型、强度、fast），`cwd` 是会话的项目目录。
    CollabOptions { cwd: String },
    /// 列出所有登记的设备和在线状态。
    Devices,
    /// 查服务器负载：CPU、内存，以及各会话和其他进程的占用。
    HostLoad,
    /// 取会话日志里偏移为 `seq` 的那一行里的图片。大图随事件发送时数据被省掉了（见 `elide_base64`），
    /// 界面要显示时再单独取。
    Images {
        session: String,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
    },
}

/// 一张图片：`data` 是 base64，和 stream-json 里 `source.data` 一样。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct ImageData {
    pub media_type: String,
    pub data: String,
}

/// 登记的设备。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct DeviceInfo {
    pub name: String,
    pub os: Option<String>,
    pub online: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct SessionInfo {
    pub id: String,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub running: bool,
    /// 日志最后更新时间，Unix 秒。
    #[cfg_attr(feature = "ts", ts(type = "number | null"))]
    pub updated: Option<u64>,
    /// 已关闭：不显示在侧边栏，可用 `/resume` 找回。
    #[serde(default)]
    pub archived: bool,
    /// 最后一次用户发言时间，Unix 秒；用于侧边栏排序。
    #[serde(default)]
    #[cfg_attr(feature = "ts", ts(type = "number | null"))]
    pub active: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

/// 服务器负载，回复 `HostLoad`。CPU 是距上一次统计的平均使用率，用千分比：整台机器所有核合计 1000。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct HostLoad {
    pub cpus: u32,
    pub cpu_permille: u32,
    /// 1、5、15 分钟平均负载，各乘 100 取整。
    pub load_x100: Vec<u32>,
    pub mem_total_mb: u32,
    pub mem_available_mb: u32,
    /// 正在运行的会话（含子进程），按 CPU 从高到低。
    pub sessions: Vec<SessionLoad>,
    /// 不属于会话的进程里占用最多的几个，按 CPU、内存从高到低。
    pub others: Vec<ProcessLoad>,
}

/// 一个会话的占用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct SessionLoad {
    pub session: String,
    pub cpu_permille: u32,
    pub mem_mb: u32,
}

/// 一个进程的占用。`cwd` 读不到（如别的用户的进程）时为空。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct ProcessLoad {
    pub pid: u32,
    pub name: String,
    pub cwd: Option<String>,
    pub cpu_permille: u32,
    pub mem_mb: u32,
}

/// 输入没有写给进程的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum AckError {
    /// 进程不在运行，没有写入。
    NotRunning,
    /// 进程一直不读输入，等了一段时间仍写不进去，没有写入。
    Stalled,
    /// 输入本身不合法（含换行、超过管道容量），没有写入。
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    /// 连接建立后的第一帧，在任何其他消息之前。
    Hello {
        version: String,
        protocol_version: u32,
    },
    /// 回复 `Input`：`error` 为空表示已完整写给进程（是否被处理看 CLI 的回传）。
    Ack {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<AckError>,
    },
    Event {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        next: u64,
        class: EventClass,
        /// `claude` 输出的一行原文，`hubd` 不解析正文。
        payload: String,
    },
    /// `[seq, next)` 里只有逐字片段，因积压被有意跳过。
    Skipped {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        next: u64,
    },
    /// 订阅已开始，先于这次订阅的任何事件发出。偏移小于 `live` 的是订阅时日志里已有的内容
    /// （历史回放），从 `live` 起是实时写入的。客户端据此判断审批是不是早就处理过了。
    /// 偏移超出日志末尾时也先发这条（`live` 是日志长度），再发 `Error`。
    Attached {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        live: u64,
        /// 日志文件 `out` 的身份（inode 加创建时间）。会话目录被清理后同一 ID 重建，`out` 从头写，身份就变了：
        /// 客户端本机缓存的偏移只在身份相同时接得上。旧版 `hubd` 不发，文件系统不记创建时间时也不发。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin: Option<String>,
    },
    /// 项目目录所在设备是否在线。
    Device {
        online: bool,
    },
    /// 会话进程状态。
    Status {
        running: bool,
    },
    /// 回复 `List`。
    Sessions {
        sessions: Vec<SessionInfo>,
        #[cfg_attr(feature = "ts", ts(type = "number | null"))]
        mem_available_mb: Option<u64>,
        /// bot 对话（见 `bots.rs`）：服务器配了 bot 目录才有，没配和旧版 `hubd` 都不带。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bots: Option<Vec<BotInfo>>,
        /// 这个 `hubd` 支持的、旧版会悄悄忽略的功能（见 `FEATURE_FORK`）；旧版不带。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        features: Option<Vec<String>>,
    },
    /// 回复 `Browse`。`entries` 是设备名或子目录的完整路径。
    Browse {
        device: Option<String>,
        path: Option<String>,
        parent: Option<String>,
        entries: Vec<String>,
        error: Option<String>,
    },
    /// 回复 `Mount`。成功时 `cwd` 是服务器上的路径。
    Mounted {
        device: String,
        path: String,
        cwd: Option<String>,
        error: Option<String>,
    },
    /// 回复 `TaskOutput`。
    TaskOutput {
        path: String,
        text: Option<String>,
        error: Option<String>,
    },
    /// 回复 `Usage`。`stats` 是统计命令输出的 JSON 原文，`hubd` 不解析。
    Usage {
        stats: Option<String>,
        error: Option<String>,
    },
    /// 回复 `Agents`。`op` 原样带回，界面靠它对应请求；`json` 是命令输出的 JSON 原文，`hubd` 不解析。
    Agents {
        op: String,
        json: Option<String>,
        error: Option<String>,
    },
    /// 回复 `CollabOptions`：`options` 是服务器命令输出的 JSON 原文，失败时为空、`error` 写原因。
    CollabOptions {
        cwd: String,
        options: Option<String>,
        error: Option<String>,
    },
    /// 回复 `Devices`。
    Devices {
        devices: Vec<DeviceInfo>,
        error: Option<String>,
    },
    /// 回复 `HostLoad`。
    HostLoad {
        load: Option<HostLoad>,
        error: Option<String>,
    },
    /// 回复 `Images`，会话在 `Frame` 的 `session` 里。`images` 按在那一行里出现的顺序；出错时为空。
    Images {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
        images: Vec<ImageData>,
        error: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    Connecting,
    Connected,
    Disconnected,
}

/// 桌面端 Rust 进程经 IPC 推给前端的事件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UiEvent {
    Connection {
        state: ConnectionState,
    },
    /// 和 `hubd` 的协议版本不一致，客户端已停止收发。`server` 为空表示对方是不发 `Hello` 的旧版。
    Version {
        server: Option<u32>,
        client: u32,
    },
    /// `Input` 的回执，见 `ServerMsg::Ack`。
    Ack {
        session: String,
        id: String,
        error: Option<AckError>,
    },
    Event {
        session: String,
        class: EventClass,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
        payload: String,
    },
    Status {
        session: String,
        running: bool,
    },
    Device {
        session: String,
        online: bool,
    },
    /// 订阅时日志的长度：偏移更小的事件是重放的历史（界面据此不把历史里的旧额度当成最新）。
    /// 先从本机缓存显示时会发两次：先是缓存末尾，收到 `hubd` 的回复后是日志长度。之后到 `Synced` 为止是“同步中”。
    Attached {
        session: String,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        live: u64,
    },
    /// 追上了最近一次 `Attached` 的 `live`：历史已经收全，同步中锁住的审批 / 提问卡片可以回复了。
    Synced {
        session: String,
    },
    /// 已显示的内容接不上服务器上的日志（本机缓存属于被清理掉的旧日志等）：界面清空这个会话，
    /// 客户端已经从头重新订阅，后面照常收到 `Attached` 和事件。
    Reset {
        session: String,
    },
    Sessions {
        sessions: Vec<SessionInfo>,
        #[cfg_attr(feature = "ts", ts(type = "number | null"))]
        mem_available_mb: Option<u64>,
        /// 见 `ServerMsg::Sessions`。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bots: Option<Vec<BotInfo>>,
        /// 见 `ServerMsg::Sessions`。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        features: Option<Vec<String>>,
    },
    Browse {
        device: Option<String>,
        path: Option<String>,
        parent: Option<String>,
        entries: Vec<String>,
        error: Option<String>,
    },
    Mounted {
        device: String,
        path: String,
        cwd: Option<String>,
        error: Option<String>,
    },
    TaskOutput {
        path: String,
        text: Option<String>,
        error: Option<String>,
    },
    Usage {
        stats: Option<String>,
        error: Option<String>,
    },
    /// 登记表命令的回复，见 `ServerMsg::Agents`。
    Agents {
        op: String,
        json: Option<String>,
        error: Option<String>,
    },
    CollabOptions {
        cwd: String,
        options: Option<String>,
        error: Option<String>,
    },
    Devices {
        devices: Vec<DeviceInfo>,
        error: Option<String>,
    },
    HostLoad {
        load: Option<HostLoad>,
        error: Option<String>,
    },
    Images {
        session: String,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        seq: u64,
        images: Vec<ImageData>,
        error: Option<String>,
    },
    Error {
        session: Option<String>,
        message: String,
    },
}

/// 一条连接上可以同时订阅多个会话，每条消息标明属于哪个会话。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(export))]
pub struct Frame {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(flatten)]
    pub msg: ServerMsg,
}

/// 给连接地址加上协议版本参数；已有同名参数时替换。
pub fn with_version_query(url: &str) -> String {
    let (base, query) = url.split_once('?').unwrap_or((url, ""));
    let prefix = format!("{VERSION_QUERY}=");
    let mut parts: Vec<String> = query
        .split('&')
        .filter(|part| !part.is_empty() && !part.starts_with(&prefix))
        .map(str::to_string)
        .collect();
    parts.push(format!("{prefix}{PROTOCOL_VERSION}"));
    let authority = base.split_once("://").map_or(base, |(_, rest)| rest);
    let slash = if authority.contains('/') { "" } else { "/" };
    format!("{base}{slash}?{}", parts.join("&"))
}

/// 请求的查询串里客户端声明的协议版本；没带表示协议 1 之前的旧版。
pub fn client_version(query: Option<&str>) -> Option<u32> {
    let prefix = format!("{VERSION_QUERY}=");
    query?
        .split('&')
        .find_map(|part| part.strip_prefix(&prefix)?.parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_start_defaults_to_an_independent_session() {
        let old = serde_json::json!({"type": "start", "session": "s1"});
        let start: ClientMsg = serde_json::from_value(old.clone()).unwrap();
        assert!(matches!(
            start,
            ClientMsg::Start {
                fork: false,
                parent: None,
                ..
            }
        ));
        assert_eq!(serde_json::to_value(start).unwrap(), old);
    }

    #[test]
    fn version_query_round_trips() {
        assert_eq!(with_version_query("ws://h:7878/ws"), "ws://h:7878/ws?v=1");
        assert_eq!(with_version_query("ws://h"), "ws://h/?v=1");
        assert_eq!(
            with_version_query("ws://h/ws?z=deflate&v=0"),
            "ws://h/ws?z=deflate&v=1"
        );
        assert_eq!(client_version(Some("z=deflate&v=1")), Some(1));
        assert_eq!(client_version(Some("z=deflate")), None);
        assert_eq!(client_version(Some("v=x")), None);
        assert_eq!(client_version(None), None);
    }

    #[test]
    fn ack_omits_error_when_written() {
        let ok = ServerMsg::Ack {
            id: "a".into(),
            error: None,
        };
        assert_eq!(
            serde_json::to_value(&ok).unwrap(),
            serde_json::json!({"type": "ack", "id": "a"})
        );
        let refused = ServerMsg::Ack {
            id: "a".into(),
            error: Some(AckError::NotRunning),
        };
        assert_eq!(
            serde_json::to_value(&refused).unwrap()["error"],
            "not_running"
        );
    }

    #[test]
    fn frame_flattens_message_next_to_session() {
        let frame = Frame {
            session: Some("s1".into()),
            msg: ServerMsg::Skipped { seq: 1, next: 2 },
        };
        let json = serde_json::to_string(&frame).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            serde_json::json!({"session": "s1", "type": "skipped", "seq": 1, "next": 2})
        );
        assert_eq!(serde_json::from_str::<Frame>(&json).unwrap(), frame);
    }
}
