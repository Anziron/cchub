import { marked, type Token, type Tokens } from "marked";
import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import { autolinkPieces, shortUrl, splitUrls, type Piece } from "./links.ts";
import { isWebUrl, openUrl } from "./platform.ts";

// 渲染成 React 元素而不是 HTML 字符串，模型输出里的标签只会显示成文字。

/**
 * 提问卡片里（和答完那一行点开后）的网址显示成“打开 域名/路径… ↗”加“复制”（12-21 用户定，设计仓库 `plans/ask-card.md`）：
 * 几百个字符的登录网址不再撑出卡片，要在别的设备上打开时复制完整网址。别处照旧显示完整网址。
 */
export const LinkChips = createContext(false);

/** 复制到剪贴板，按钮上显示 1.5 秒“已复制 / 复制失败”。 */
function useCopy(): ["" | "已复制" | "复制失败", (text: string) => void] {
  const [copied, setCopied] = useState<"" | "已复制" | "复制失败">("");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (text: string) => {
    const show = (state: "已复制" | "复制失败") => {
      setCopied(state);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(""), 1500);
    };
    navigator.clipboard.writeText(text).then(() => show("已复制"), () => show("复制失败"));
  };
  return [copied, copy];
}

function LinkChip({ url, children }: { url: string; children?: ReactNode }) {
  const [copied, copy] = useCopy();
  return (
    <span className="link-chip">
      <a className="link" href={url} title={url} onClick={(event) => { event.preventDefault(); openUrl(url); }}>
        <span>打开 {children ?? shortUrl(url)}</span>
        <Icon name="external" size={12} />
      </a>
      <button type="button" className="chip-copy" title="复制完整网址" aria-live="polite" onClick={() => copy(url)}>{copied || "复制"}</button>
    </span>
  );
}

/** 网页链接：点击用系统浏览器打开，不在应用窗口里跳转。在 `LinkChips` 里显示成短的“打开 / 复制”。 */
export function WebLink({ url, children }: { url: string; children?: ReactNode }) {
  if (useContext(LinkChips)) return <LinkChip url={url}>{children}</LinkChip>;
  return (
    <a className="link" href={url} title={url} onClick={(event) => { event.preventDefault(); openUrl(url); }}>
      {children ?? url}
    </a>
  );
}

function pieces(parts: Piece[]): ReactNode[] {
  return parts.map((part, i) => (typeof part === "string" ? part : <WebLink key={i} url={part.url} />));
}

/** 纯文本里的网址变成可点的链接（工具输出等）。网址到哪为止见 `links.ts`。 */
export function linkify(text: string): ReactNode {
  return text.includes("http") ? pieces(splitUrls(text)) : text;
}

function inline(tokens: Token[] | undefined): ReactNode {
  return tokens?.map((token, i) => {
    switch (token.type) {
      case "strong":
        return <strong key={i}>{inline((token as Tokens.Strong).tokens)}</strong>;
      case "em":
        return <em key={i}>{inline((token as Tokens.Em).tokens)}</em>;
      case "del":
        return <del key={i}>{inline((token as Tokens.Del).tokens)}</del>;
      case "codespan":
        return <code key={i}>{(token as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={i} />;
      case "link": {
        const { href, tokens: children } = token as Tokens.Link;
        if (!isWebUrl(href)) return <span key={i} className="link" title={href}>{inline(children)}</span>;
        const auto = autolinkPieces(token as Tokens.Link);
        return auto ? <Fragment key={i}>{pieces(auto)}</Fragment> : <WebLink key={i} url={href}>{inline(children)}</WebLink>;
      }
      case "text":
        return "tokens" in token && token.tokens ? inline(token.tokens) : decode(token.text);
      case "escape":
        return decode((token as Tokens.Escape).text);
      default:
        return token.raw;
    }
  });
}

/** marked 的文本是转义过的，这里交给 React 转义，要还原。 */
function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
    ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name] ?? name,
  );
}

function CodeBlock({ token }: { token: Tokens.Code }) {
  const [copied, copy] = useCopy();
  return (
    <div className="codeblock">
      <header>
        <span>{token.lang || "text"}</span>
        <span role="button" className={copied ? "copied" : undefined} aria-live="polite" onClick={() => copy(token.text)}>{copied || "复制"}</span>
      </header>
      <pre>{token.text}</pre>
    </div>
  );
}

function block(token: Token, key: number): ReactNode {
  switch (token.type) {
    case "paragraph":
      return <p key={key}>{inline((token as Tokens.Paragraph).tokens)}</p>;
    case "heading": {
      const heading = token as Tokens.Heading;
      const Tag = `h${Math.min(heading.depth + 2, 6)}` as "h3";
      return <Tag key={key}>{inline(heading.tokens)}</Tag>;
    }
    case "code":
      return <CodeBlock key={key} token={token as Tokens.Code} />;
    case "list": {
      const list = token as Tokens.List;
      const Tag = list.ordered ? "ol" : "ul";
      return (
        <Tag key={key}>
          {list.items.map((item, i) => (
            <li key={i}>{item.tokens.map((t, j) => (t.type === "text" ? <span key={j}>{inline((t as Tokens.Text).tokens) ?? t.raw}</span> : block(t, j)))}</li>
          ))}
        </Tag>
      );
    }
    case "blockquote":
      return <blockquote key={key}>{(token as Tokens.Blockquote).tokens.map(block)}</blockquote>;
    case "table": {
      const table = token as Tokens.Table;
      return (
        <table key={key}>
          <thead><tr>{table.header.map((cell, i) => <th key={i}>{inline(cell.tokens)}</th>)}</tr></thead>
          <tbody>{table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{inline(cell.tokens)}</td>)}</tr>)}</tbody>
        </table>
      );
    }
    case "hr":
      return <hr key={key} />;
    case "space":
      return null;
    case "html":
      return <p key={key}>{token.raw}</p>;
    case "text":
      return <p key={key}>{"tokens" in token ? inline(token.tokens) : token.raw}</p>;
    default:
      return <p key={key}>{token.raw}</p>;
  }
}

const LIVE_PARSE_MS = 80;

/** 正在输出时限频：值最多每 `ms` 毫秒更新一次；关闭后立即返回最新值。 */
function useThrottled(value: string, ms: number, enabled: boolean): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, Math.max(0, last.current + ms - Date.now()));
    return () => clearTimeout(timer);
  }, [value, ms, enabled]);
  return enabled ? shown : value;
}

/** 一个块级元素。原文没变就不重画：流式输出时前面已完成的块不动，只有最后一块在变。 */
const Block = memo(
  function Block({ token, index }: { token: Token; index: number }) {
    return <>{block(token, index)}</>;
  },
  (a, b) => a.token.raw === b.token.raw && a.token.type === b.token.type && a.index === b.index,
);

/** `breaks`：单个换行也换行（提问卡片：Claude 写的问题常一行说明、一行网址、一行下一步）。 */
export const Markdown = memo(function Markdown({ text, live = false, breaks = false }: { text: string; live?: boolean; breaks?: boolean }) {
  // 流式消息每个片段都重新解析整段很费 CPU，限到 80ms 一次；完整文本立即渲染。
  // 解析结果按文本缓存：父组件因别的原因重渲染时不重新解析。
  const shown = useThrottled(text, LIVE_PARSE_MS, live);
  // 传选项会整个替换默认值（gfm 也没了），所以在默认值上改。
  const tokens = useMemo(() => (breaks ? marked.lexer(shown, { ...marked.defaults, breaks: true }) : marked.lexer(shown)), [shown, breaks]);
  return <div className="reply">{tokens.map((token, i) => <Block key={i} token={token} index={i} />)}</div>;
});
