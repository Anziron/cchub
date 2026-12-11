//! 来访身份校验。`hubd` 能间接在服务器上执行命令，来访者身份无法确认时一律拒绝。

// 每个新连接问一次 `tailscale whois`（建连接时，不在消息热路径上）。
#![allow(clippy::disallowed_methods)]

use std::net::{IpAddr, SocketAddr};
use std::process::Command;
use std::time::Duration;

use crate::bots::Via;
use crate::runner;

const WHOIS_TIMEOUT: Duration = Duration::from_secs(5);

/// Tailscale 的地址段：100.64.0.0/10 和 fd7a:115c:a1e0::/48。
pub fn is_tailscale_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            a == 100 && (64..128).contains(&b)
        }
        IpAddr::V6(ip) => matches!(ip.segments(), [0xfd7a, 0x115c, 0xa1e0, ..]),
    }
}

/// whois 的账号（`UserProfile.LoginName`）和设备名（`Node.ComputedName`，Tailscale 后台显示的短名）。
fn identity(whois_json: &[u8]) -> Option<Via> {
    let value: serde_json::Value = serde_json::from_slice(whois_json).ok()?;
    let login = value.pointer("/UserProfile/LoginName")?.as_str()?;
    let node = value.pointer("/Node/ComputedName").and_then(|n| n.as_str());
    Some(Via {
        login: login.to_string(),
        node: node.unwrap_or_default().to_string(),
    })
}

fn tailscale_whois(peer: SocketAddr) -> Option<Via> {
    let mut command = Command::new("tailscale");
    command.args(["whois", "--json"]).arg(peer.to_string());
    let (success, output) = runner::run(command, WHOIS_TIMEOUT)?;
    if success {
        identity(&output)
    } else {
        None
    }
}

/// 来访的是谁；不放行时为空。`allowed_nodes` 为空表示不限设备。
pub fn identify(
    peer: SocketAddr,
    listen: SocketAddr,
    allowed_users: &[String],
    allowed_nodes: &[String],
) -> Option<Via> {
    identify_with(peer, listen, allowed_users, allowed_nodes, tailscale_whois)
}

/// 只监听回环时，来访的只能是本机，放行（测试和临时实例用），认不出是谁（账号、设备都是空串）。
/// 监听 Tailscale 地址时，本机进程（包括会话里模型跑的命令）连过来，源地址是回环或监听地址本身，
/// 而服务器节点和设备属于同一个账号，whois 会放行；它们能给自己批审批、开会话，所以一律拒绝。
/// 账号对上还不够时（同一账号下还有不该连 hubd 的节点，比如别的服务器）配 `allowed_nodes`，只放行名单上的设备。
fn identify_with(
    peer: SocketAddr,
    listen: SocketAddr,
    allowed_users: &[String],
    allowed_nodes: &[String],
    lookup: impl FnOnce(SocketAddr) -> Option<Via>,
) -> Option<Via> {
    if listen.ip().is_loopback() {
        return peer.ip().is_loopback().then(Via::default);
    }
    if peer.ip().is_loopback() || peer.ip() == listen.ip() || !is_tailscale_ip(peer.ip()) {
        return None;
    }
    lookup(peer).filter(|who| {
        allowed_users.contains(&who.login)
            && (allowed_nodes.is_empty() || allowed_nodes.contains(&who.node))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(text: &str) -> SocketAddr {
        text.parse().unwrap()
    }

    fn who(login: &str, node: &str) -> Via {
        Via {
            login: login.to_string(),
            node: node.to_string(),
        }
    }

    fn allowed(peer: SocketAddr, listen: SocketAddr, users: &[String], found: Option<Via>) -> bool {
        identify_with(peer, listen, users, &[], |_| found).is_some()
    }

    #[test]
    fn recognizes_tailscale_ranges() {
        for ip in ["100.64.0.1", "100.127.255.255", "fd7a:115c:a1e0::1"] {
            assert!(is_tailscale_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["100.63.0.1", "100.128.0.1", "10.0.0.1", "fd7a:115c:a1e1::1"] {
            assert!(!is_tailscale_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn loopback_listen_only_serves_this_host() {
        let listen = addr("127.0.0.1:7878");
        assert_eq!(
            identify_with(addr("127.0.0.1:1"), listen, &[], &[], |_| None),
            Some(Via::default())
        );
    }

    #[test]
    fn rejects_this_host_when_listening_on_tailscale() {
        // 服务器自己也是这个账号的节点：本机进程连监听地址时，源地址就是监听地址，whois 会放行。
        let users = vec!["me@example".to_string()];
        let listen = addr("100.90.0.1:7878");
        let me = || Some(who("me@example", "server"));
        assert!(!allowed(addr("100.90.0.1:5555"), listen, &users, me()));
        assert!(!allowed(addr("127.0.0.1:5555"), listen, &users, me()));
        assert!(!allowed(addr("[::1]:5555"), listen, &users, me()));
        assert!(allowed(addr("100.64.0.2:5555"), listen, &users, me()));
    }

    #[test]
    fn fails_closed() {
        let users = vec!["me@example".to_string()];
        let listen = addr("100.90.0.1:7878");
        let peer = addr("100.64.0.2:1000");
        assert!(allowed(
            peer,
            listen,
            &users,
            Some(who("me@example", "laptop"))
        ));
        assert!(!allowed(
            peer,
            listen,
            &users,
            Some(who("other@example", "laptop"))
        ));
        assert!(!allowed(peer, listen, &users, None));
        assert!(!allowed(
            peer,
            listen,
            &[],
            Some(who("me@example", "laptop"))
        ));
        assert!(!allowed(
            addr("8.8.8.8:1"),
            listen,
            &users,
            Some(who("me@example", "laptop"))
        ));
    }

    #[test]
    fn unlisted_node_is_rejected() {
        // 同一账号下不该连 hubd 的节点（比如别的服务器）：配了设备名单就不放行。
        let users = vec!["me@example".to_string()];
        let nodes = vec!["laptop".to_string(), "phone".to_string()];
        let listen = addr("100.90.0.1:7878");
        let peer = addr("100.64.0.2:1000");
        let check = |node: &str| {
            identify_with(peer, listen, &users, &nodes, |_| {
                Some(who("me@example", node))
            })
        };
        assert_eq!(check("phone"), Some(who("me@example", "phone")));
        assert_eq!(check("vps"), None);
        assert_eq!(check(""), None);
        // 没配名单时只看账号（以前的行为）。
        assert!(identify_with(peer, listen, &users, &[], |_| Some(who(
            "me@example",
            "vps"
        )))
        .is_some());
    }

    #[test]
    fn parses_login_and_node_name() {
        let json = br#"{"Node":{"Name":"laptop.tail1.ts.net.","ComputedName":"laptop"},"UserProfile":{"LoginName":"me@example"}}"#;
        assert_eq!(identity(json), Some(who("me@example", "laptop")));
        let no_node = br#"{"Node":{"Name":"x"},"UserProfile":{"LoginName":"me@example"}}"#;
        assert_eq!(identity(no_node), Some(who("me@example", "")));
        assert_eq!(identity(b"{}"), None);
        assert_eq!(identity(b"not json"), None);
    }
}
