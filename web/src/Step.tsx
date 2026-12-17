import { useState, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";

/**
 * 可展开的一步。展开时才渲染内容，大结果不占 DOM；没有内容的点不开。`peek` 是收起时显示在这一行下面的内容
 * （目前是这一组读过的图），展开后由内容自己显示；带 peek 的展开不做高度动画，一步到位：peek 一拿掉就开始长高的话，
 * 下面的内容先往上缩再被撑回去，看起来跳一下。`anchor` 记下这一步包含的工具调用 ID（空格分隔），「图片」窗格按它定位。
 * `icon` 是图标名，或画好的图标（派活、讨论那一块画智能体的标志）；`tail` 跟在 `label` 后面、不随它截断（那一块的状态）。
 */
export function Step({ icon, label, tail, children, className, peek, anchor }: { icon: string | ReactNode; label: ReactNode; tail?: ReactNode; children?: ReactNode; className?: string; peek?: ReactNode; anchor?: string }) {
  const [open, setOpen] = useState(false);
  const classes = ["step", className, peek ? "has-peek" : "", children ? "" : "static"].filter(Boolean).join(" ");
  // 开关由这里定，不等浏览器自己切换后异步发的 toggle：否则收起时 details 先合上、peek 下一帧才出现，中间空一帧。
  // onToggle 只用来跟上浏览器自己打开的情况（如页内查找）。
  return (
    <>
      <details open={open} className={classes} data-anchor={anchor} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary onClick={(event) => {
          event.preventDefault();
          if (children) setOpen(!open);
        }}>
          {typeof icon === "string" ? <Icon name={icon} size={14} /> : icon}
          <span className="label">{label}</span>
          {tail}
          {children ? <Icon name="chev" size={12} className="chev" /> : null}
        </summary>
        {open ? children : null}
      </details>
      {open ? null : peek}
    </>
  );
}
