//! 服务器上的检测记录由 cc-exec 管理，hubd 只转发其原文。
#![allow(clippy::disallowed_methods)]

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use crate::runner::{self, Outcome};

pub fn options(config: &str, cwd: &str) -> Result<String, String> {
    read(config, cwd, Duration::from_secs(15))
}

fn read(config: &str, cwd: &str, timeout: Duration) -> Result<String, String> {
    let mut parts = config.split_whitespace();
    let program = parts
        .next()
        .ok_or_else(|| "服务器没有配置协同选项命令".to_string())?;
    if !Path::new(cwd).is_absolute() {
        return Err("项目目录必须是绝对路径".to_string());
    }
    let mut command = Command::new(program);
    command.args(parts).arg("--cwd").arg(cwd);
    match runner::run_logged(command, timeout, "读取协同选项失败") {
        Outcome::Exited {
            success: true,
            stdout,
            ..
        } => String::from_utf8(stdout).map_err(|_| "协同选项命令的输出不是 UTF-8".to_string()),
        Outcome::Exited { .. } => Err("协同选项命令出错了，请检查服务器日志".to_string()),
        _ => Err("协同选项命令没有安装，或运行超时".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_stdout_verbatim_and_passes_cwd_as_one_argument() {
        let cwd = "/a b;$x";
        let expected = format!("--cwd\n{cwd}\n");
        assert_eq!(options("printf %s\\n", cwd).unwrap(), expected);
    }

    #[test]
    fn rejects_failed_missing_and_unconfigured_commands() {
        assert_eq!(
            options("false", "/").unwrap_err(),
            "协同选项命令出错了，请检查服务器日志"
        );
        assert_eq!(
            options("/nonexistent/cc-exec", "/").unwrap_err(),
            "协同选项命令没有安装，或运行超时"
        );
        let missing_config = options("", "/").unwrap_err();
        assert_eq!(missing_config, "服务器没有配置协同选项命令");
        let relative = options("echo", ".").unwrap_err();
        assert_eq!(relative, "项目目录必须是绝对路径");
    }

    #[test]
    fn times_out() {
        let timeout = Duration::from_millis(100);
        let error = read("sh -c sleep${IFS}10", "/", timeout).unwrap_err();
        assert_eq!(error, "协同选项命令没有安装，或运行超时");
    }
}
