/**
 * 大图的缩放和拖动：纯几何，不碰 DOM。组件（ZoomView.tsx）把滚轮、拖动、双指、按钮换成这里的调用。
 * 尺寸和坐标都是 CSS 像素，点以放图区域（舞台）的中心为原点；`scale` 是相对原图像素的倍数（1 = 100%）。
 */

export interface Size {
  width: number;
  height: number;
}

/** 图片中心相对舞台中心的偏移，和缩放倍数。 */
export interface View {
  scale: number;
  x: number;
  y: number;
}

/** 按钮和 + / - 键一档一档跳的倍数，同 ChatGPT 桌面端的图片预览和浏览器的缩放档位；头尾就是缩放范围。 */
export const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** 比较倍数时的余量：算过一遍的 0.62 可能变成 0.6199999。 */
const EPS = 1e-6;

/** 适应窗口的倍数：整张放得下，小图不放大。 */
export const fitScale = (image: Size, stage: Size): number => Math.min(1, stage.width / image.width, stage.height / image.height);

/** 缩放范围：25%～500%；适应窗口比 25% 还小的大图，最小到适应窗口。 */
const scaleRange = (image: Size, stage: Size): [number, number] => [Math.min(STEPS[0], fitScale(image, stage)), STEPS[STEPS.length - 1]];

/** 收进范围：倍数夹在缩放范围内；比舞台大的方向上图片边缘不进到舞台里，比舞台小的方向居中。 */
export function clampView(view: View, image: Size, stage: Size): View {
  const [min, max] = scaleRange(image, stage);
  const scale = clamp(view.scale, min, max);
  const room = (length: number, box: number) => Math.max(0, (length * scale - box) / 2);
  const rx = room(image.width, stage.width);
  const ry = room(image.height, stage.height);
  return { scale, x: clamp(view.x, -rx, rx), y: clamp(view.y, -ry, ry) };
}

export interface Point {
  x: number;
  y: number;
}

/**
 * 手势的通用形式：开始时 `from` 下面的那块图片挪到 `to`，倍数变成 `scale`，结果收进范围。
 * 拖动是倍数不变；滚轮、按钮、双击是 `from` 和 `to` 同一点；双指两样都有（倍数按两指距离的比例）。
 */
export function moveView(start: View, from: Point, to: Point, scale: number, image: Size, stage: Size): View {
  const [min, max] = scaleRange(image, stage);
  const next = clamp(scale, min, max);
  const k = next / start.scale;
  return clampView({ scale: next, x: to.x - (from.x - start.x) * k, y: to.y - (from.y - start.y) * k }, image, stage);
}

/** 按钮和 + / - 键：跳到上一档或下一档（适应窗口那一档也算），到头就停。 */
export function stepScale(scale: number, direction: 1 | -1, fit: number): number {
  const steps = [...new Set([...STEPS, fit])].sort((a, b) => a - b);
  if (direction > 0) return steps.find((s) => s > scale + EPS) ?? steps[steps.length - 1];
  return [...steps].reverse().find((s) => s < scale - EPS) ?? steps[0];
}

/** 双击、点比例：放大了（超过适应窗口）就回到适应窗口，否则放到 100%；本来就不超过 100% 的小图放到 200%。 */
export function toggleScale(scale: number, fit: number): number {
  if (scale > fit + EPS) return fit;
  return fit < 1 ? 1 : 2;
}

/**
 * 滚轮转一下的缩放倍数（同 d3-zoom 的算法）：按像素的增量每 100px 是 2 的 0.2 次方（约 1.15 倍），按行、按页的先换算；
 * 触控板捏合在浏览器里是带 `ctrlKey` 的滚轮、增量很小，灵敏度乘 10。按住 Ctrl 转鼠标滚轮也会乘 10，所以一次最多 2 倍。
 */
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  const perUnit = deltaMode === 1 ? 0.05 : deltaMode === 2 ? 1 : 0.002;
  return clamp(2 ** (-deltaY * perUnit * (ctrlKey ? 10 : 1)), 0.5, 2);
}

/** 能不能拖：图片在某个方向上比舞台大。 */
export const canPan = (view: View, image: Size, stage: Size): boolean =>
  image.width * view.scale > stage.width + EPS || image.height * view.scale > stage.height + EPS;

/** 算不算放大：超过适应窗口才算。没放大时手指左右滑是翻页。 */
export const zoomedIn = (view: View, image: Size, stage: Size): boolean => view.scale > fitScale(image, stage) + EPS;

export const percentText = (scale: number): string => `${Math.round(scale * 100)}%`;

/** 没放大时手指左右滑，松手时决定翻不翻页：横向滑过舞台宽度的 18%（至少 48px）且比竖向多才翻；1 下一张，-1 上一张，0 弹回。 */
export function swipeStep(dx: number, dy: number, stageWidth: number): -1 | 0 | 1 {
  if (Math.abs(dx) < Math.max(48, stageWidth * 0.18) || Math.abs(dx) < Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
