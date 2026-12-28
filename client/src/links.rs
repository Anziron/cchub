//! 哪些链接可以交给系统打开。

/// 只放行 http(s)，其他协议（file:、自定义协议）可能被拿来启动本机程序。
pub fn is_web_url(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && !url.chars().any(|c| c.is_control())
}

#[cfg(test)]
mod tests {
    use super::is_web_url;

    #[test]
    fn only_http_links_can_be_opened() {
        assert!(is_web_url("https://example.com/a?b=1&c=2"));
        assert!(is_web_url("HTTP://example.com"));
        assert!(!is_web_url("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_web_url("javascript:alert(1)"));
        assert!(!is_web_url("ms-settings:"));
        assert!(!is_web_url("https://example.com/\nx"));
    }
}
