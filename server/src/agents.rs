//! 登记表（设备 / 智能体配置）：交给外部命令，`hubd` 只转发，不解析请求体和输出。
//!
//! 命令约定（默认 `cc-agents hub`，可用 `HUBD_AGENTS_CMD` 替换，为空时关闭）：
//! 按空白切成程序和参数，最后追加 `op`；请求体 JSON 原文从标准输入给它。成功时退出码 0，
//! 标准输出是一行 JSON，`hubd` 去掉首尾空白后原样回；失败时退出码非 0，stderr 最后一行是原因。

// 登记表交给外部命令，用户打开配置页时才跑，经 runner 带超时运行。
#![allow(clippy::disallowed_methods)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use crate::runner::{self, Outcome};

const TIMEOUT: Duration = Duration::from_secs(30);
/// 输出上限：命令出错时不把大量内容转给客户端。
const MAX_OUTPUT: usize = 4 * 1024 * 1024;
/// 请求体上限。
const MAX_BODY: usize = 64 * 1024;
/// 报错最多这么多字符。
const MAX_ERROR_CHARS: usize = 500;
/// 没配命令，或服务器上没有这个程序（`cc-agents` 没公开）。客户端认这一句，认出来就不显示「设备」页：
/// 改字要和 `web/src/agents.ts` 的 `isAgentsAbsent` 一起改。
const ABSENT: &str = "服务器没有配置登记表命令";

/// `^[a-z][a-z-]{0,31}$`：只让操作名进命令行，不能夹带选项或路径。
fn valid_op(op: &str) -> bool {
    let mut chars = op.chars();
    op.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c == '-')
}

/// 有没有这个程序：带 `/` 的就看它，别的在 `PATH` 里找（没有 `PATH` 时不下结论，照常去起）。
fn installed(program: &str) -> bool {
    let runnable = |path: &Path| {
        path.metadata()
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    };
    if program.contains('/') {
        return runnable(Path::new(program));
    }
    std::env::var_os("PATH")
        .is_none_or(|dirs| std::env::split_paths(&dirs).any(|dir| runnable(&dir.join(program))))
}

/// `scope_memory_mb` 大于 0 时放进独立的 systemd scope：`hubd` 自己的 `MemoryMax` 很小。
fn command(parts: &[&str], op: &str, scope_memory_mb: u64) -> Command {
    let (program, args) = parts.split_first().expect("调用前已检查非空");
    let mut command = if scope_memory_mb > 0 {
        let mut command = Command::new("systemd-run");
        command
            .args(["-q", "--scope", "--collect", "-p"])
            .arg(format!("MemoryMax={scope_memory_mb}M"))
            .arg(program);
        command
    } else {
        Command::new(program)
    };
    command.args(args).arg(op);
    command
}

/// stderr 最后一行非空的内容，最多 `MAX_ERROR_CHARS` 个字符。
fn last_line(stderr: &[u8]) -> Option<String> {
    String::from_utf8_lossy(stderr)
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(MAX_ERROR_CHARS).collect())
}

pub fn run(cmd: &str, op: &str, body: &str, scope_memory_mb: u64) -> Result<String, String> {
    let parts: Vec<&str> = cmd.split_whitespace().collect();
    let Some(program) = parts.first() else {
        return Err(ABSENT.to_string());
    };
    if !valid_op(op) {
        return Err(format!(
            "操作名不合格：{}",
            op.chars().take(40).collect::<String>()
        ));
    }
    if body.len() > MAX_BODY {
        return Err("请求内容过大".to_string());
    }
    if !installed(program) {
        return Err(ABSENT.to_string());
    }
    match runner::run_with_stdin(
        command(&parts, op, scope_memory_mb),
        TIMEOUT,
        body.as_bytes(),
    ) {
        Outcome::Exited {
            success: true,
            stdout,
            ..
        } => {
            if stdout.len() > MAX_OUTPUT {
                return Err("登记表命令的输出过大".to_string());
            }
            match String::from_utf8_lossy(&stdout).trim() {
                "" => Err("登记表命令没有输出".to_string()),
                text => Ok(text.to_string()),
            }
        }
        Outcome::Exited { stderr, code, .. } => {
            Err(last_line(&stderr).unwrap_or_else(|| match code {
                Some(code) => format!("登记表命令出错（退出码 {code}）"),
                None => "登记表命令出错（被信号结束）".to_string(),
            }))
        }
        Outcome::TimedOut | Outcome::Failed => Err("登记表命令起不来，或运行超时".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_op_as_last_argument() {
        assert_eq!(run("echo hub", "list", "", 0), Ok("hub list".to_string()));
        assert_eq!(
            run("  echo   a  b ", "set", "", 0),
            Ok("a b set".to_string())
        );
    }

    #[test]
    fn body_goes_to_stdin_verbatim() {
        let body = "{\"type\":\"x\",\"名字\":\"a\\nb\"}\n  尾部";
        // `sh -c cat` 把标准输入原样输出（op 成了 $0，cat 不会拿它当文件名）；输出只去掉首尾空白。
        assert_eq!(
            run("sh -c cat", "list", body, 0),
            Ok(body.trim().to_string())
        );
    }

    #[test]
    fn bad_op_never_starts_the_command() {
        for op in [
            "",
            "List",
            "-x",
            "a b",
            "a;b",
            "a/b",
            "1a",
            "../x",
            &"a".repeat(33),
        ] {
            // 命令不存在也先说操作名不对：校验在前。
            let error = run("/nonexistent/cc-agents", op, "", 0).unwrap_err();
            assert!(error.starts_with("操作名不合格"), "{op}：{error}");
        }
        assert!(run("echo", &"a".repeat(32), "", 0).is_ok());
        assert!(run("echo", "session-get", "", 0).is_ok());
    }

    #[test]
    fn oversized_body_is_refused() {
        let body = "x".repeat(MAX_BODY + 1);
        assert_eq!(
            run("/nonexistent/cc-agents", "list", &body, 0),
            Err("请求内容过大".to_string())
        );
        assert!(run("sh -c cat", "list", &"x".repeat(MAX_BODY), 0).is_ok());
    }

    #[test]
    fn failure_reports_last_nonempty_stderr_line() {
        let script = "echo 前一行 >&2; echo 'cc-agents: 不认识的操作：x' >&2; echo >&2; exit 1";
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        match runner::run_with_stdin(command, Duration::from_secs(5), b"") {
            Outcome::Exited { stderr, .. } => assert_eq!(
                last_line(&stderr),
                Some("cc-agents: 不认识的操作：x".to_string())
            ),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            run("false", "list", "", 0),
            Err("登记表命令出错（退出码 1）".to_string())
        );
        assert_eq!(last_line(&[b'a'; 900]).unwrap().chars().count(), 500);
    }

    /// 客户端只认这一句（`agentsStore.ts` 的 `absent`）：没配、没装都说它，有没有 scope 一样。
    #[test]
    fn missing_or_empty_command_says_there_is_no_registry() {
        for (cmd, memory) in [
            ("", 0),
            ("/nonexistent/cc-agents hub", 0),
            ("no-such-cc-agents hub", 0),
            ("no-such-cc-agents hub", 100),
            // 有这个文件，但不是能跑的程序。
            ("/etc/hostname hub", 0),
        ] {
            assert_eq!(
                run(cmd, "list", "", memory),
                Err("服务器没有配置登记表命令".to_string()),
                "{cmd}"
            );
        }
        assert!(run("true", "list", "", 0).is_err());
    }
}
