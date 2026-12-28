import { invoke, isTauri } from "@tauri-apps/api/core";

export const isWebUrl = (url: string) => /^https?:\/\//i.test(url.trim());

/** 用系统浏览器打开网页链接。桌面端走 `open_url` 命令；手机端和开发时的浏览器用 `window.open`。 */
export function openUrl(url: string): void {
  if (!isWebUrl(url)) return;
  if (isTauri() && !isAndroid) void invoke("open_url", { url }).catch(() => window.open(url, "_blank", "noopener"));
  else window.open(url, "_blank", "noopener");
}

/** 只有桌面端能把窗口置顶。 */
export const canPin = () => isTauri() && !isAndroid;

/** 窗口总在最上面。走桌面端的 `set_on_top` 命令。 */
export function setOnTop(on: boolean): Promise<void> {
  return canPin() ? invoke<void>("set_on_top", { on }) : Promise.resolve();
}

/**
 * 桌面端去掉了系统标题栏，顶栏兼做标题栏并自带窗口按钮。
 * 开发时浏览器里加 `?frame=custom` 可以模拟显示按钮（按钮不起作用）。
 */
export const customFrame = () => (isTauri() && !isAndroid) || (import.meta.env.DEV && new URLSearchParams(location.search).get("frame") === "custom");

/** 窗口操作，只在桌面端有效；浏览器里的模拟什么也不做。 */
export const windowOps = {
  minimize: () => (isTauri() ? import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().minimize()) : Promise.resolve()),
  toggleMaximize: () => (isTauri() ? import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()) : Promise.resolve()),
  close: () => (isTauri() ? import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().close()) : Promise.resolve()),
};

/** 订阅最大化状态：先查一次，窗口尺寸变化时再查。返回取消订阅的函数。 */
export function watchMaximized(onChange: (maximized: boolean) => void): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | undefined;
  let gone = false;
  void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
    const win = getCurrentWindow();
    const sync = () => void win.isMaximized().then((m) => { if (!gone) onChange(m); });
    sync();
    const fn = await win.onResized(sync);
    if (gone) fn();
    else unlisten = fn;
  });
  return () => {
    gone = true;
    unlisten?.();
  };
}

/** 触屏上回车换行、不自动弹键盘。 */
export const isTouch = matchMedia("(pointer: coarse)").matches;
export const isAndroid = /Android/i.test(navigator.userAgent);
/**
 * 窗口看得见（没最小化、没缩到托盘、没被完全挡住）。读秒和动画按这个暂停，不按焦点：
 * 用户常把 cchub 放在旁边看着、焦点在别的窗口。
 */
export const pageVisible = () => document.visibilityState === "visible";
/** 窄屏下会话列表是一个抽屉。 */
export const isNarrow = () => matchMedia("(max-width: 860px)").matches;

/**
 * 对话外的窗口快捷键仍交给主会话；窗格中的输入、卡片和按钮只操作各自的会话。哪都没点（焦点在页面上）、页面上又只有一段对话时
 * 就是它：「设备」页没有主会话，右边那段的卡片也要能按键。开着弹窗、大图时谁也不收：点掉弹窗里的一项后焦点会落到页面上，
 * 这时按回车不能批准到后面的卡片。
 */
export function ownsChatInput(key: string, main: string | null, target = document.activeElement): boolean {
  if (document.querySelector('[aria-modal="true"]') || target?.closest('[role="dialog"]')) return false;
  const chats = target && target !== document.body ? [] : document.querySelectorAll<HTMLElement>("[data-chat-session]");
  const owner = chats.length === 1 ? chats[0] : target?.closest<HTMLElement>("[data-chat-session]");
  return key === (owner?.dataset.chatSession ?? main ?? "");
}

/**
 * 从系统拖进窗口的文件。只有桌面端拿得到完整路径（Tauri 的拖放事件）；浏览器和手机上不支持，返回空操作。
 * `hover` 在拖进窗口时为真、离开或放下时为假。
 */
export function onFileDrop(handlers: { accepts: (target: Element | null) => boolean; hover: (on: boolean) => void; drop: (paths: string[]) => void }): () => void {
  if (!isTauri() || isAndroid) return () => {};
  let unlisten: (() => void) | undefined;
  let gone = false;
  void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
    getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "leave") {
        handlers.hover(false);
        return;
      }
      const { x, y } = payload.position;
      const accepts = handlers.accepts(document.elementFromPoint(x / devicePixelRatio, y / devicePixelRatio));
      if (payload.type === "drop") {
        handlers.hover(false);
        if (accepts && payload.paths.length) handlers.drop(payload.paths);
      } else {
        handlers.hover(accepts);
      }
    }).then((fn) => (gone ? fn() : (unlisten = fn))),
  );
  return () => {
    gone = true;
    unlisten?.();
  };
}

export interface BackgroundStatus {
  notificationsAllowed: boolean;
  batteryUnrestricted: boolean;
}

export const backgroundStatus = () => invoke<BackgroundStatus>("background_status");
export const requestBatteryUnrestricted = () => invoke<void>("request_battery_unrestricted");
export const takeOpenedSession = () => invoke<string | null>("take_opened_session");
