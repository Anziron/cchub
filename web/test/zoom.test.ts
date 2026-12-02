// 大图的缩放和拖动（纯几何）：适应窗口、范围、收进边界、指着一点缩放、拖动和双指、档位、双击、滚轮、滑动翻页。
// 运行：node --test web/test/zoom.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { canPan, clampView, fitScale, moveView, percentText, stepScale, swipeStep, toggleScale, wheelFactor, zoomedIn } from "../src/zoom.ts";

const wide = { width: 2000, height: 1000 };
const stage = { width: 1000, height: 800 };

test("适应窗口：大图整张放得下，小图不放大", () => {
  assert.equal(fitScale(wide, stage), 0.5);
  assert.equal(fitScale({ width: 400, height: 300 }, stage), 1);
});

test("收进边界：比舞台大的方向上边缘不进到舞台里，比舞台小的方向居中", () => {
  // 100% 时 2000×1000：横向能移 ±500，竖向能移 ±100。
  assert.deepEqual(clampView({ scale: 1, x: 900, y: -300 }, wide, stage), { scale: 1, x: 500, y: -100 });
  // 适应窗口时两个方向都放得下，只能居中。
  assert.deepEqual(clampView({ scale: 0.5, x: 40, y: 40 }, wide, stage), { scale: 0.5, x: 0, y: 0 });
});

test("倍数夹在 25%～500%；适应窗口比 25% 还小的大图，最小到适应窗口", () => {
  assert.equal(clampView({ scale: 10, x: 0, y: 0 }, wide, stage).scale, 5);
  assert.equal(clampView({ scale: 0.1, x: 0, y: 0 }, wide, stage).scale, 0.25);
  assert.equal(clampView({ scale: 0.05, x: 0, y: 0 }, { width: 8000, height: 4000 }, stage).scale, 0.125);
});

const fit = { scale: 0.5, x: 0, y: 0 };

test("指着一点缩放：那一点下面的图片内容不动", () => {
  // 适应窗口时 (250, 100) 下面是原图中心右 500、下 200 的像素；放到 100% 后它还在 (250, 100)。
  const at = { x: 250, y: 100 };
  assert.deepEqual(moveView(fit, at, at, 1, wide, stage), { scale: 1, x: -250, y: -100 });
});

test("拖动：图片跟着指针走，到边为止", () => {
  const full = { scale: 1, x: 0, y: 0 };
  const from = { x: 0, y: 0 };
  assert.deepEqual(moveView(full, from, { x: 100, y: 50 }, 1, wide, stage), { scale: 1, x: 100, y: 50 });
  assert.deepEqual(moveView(full, from, { x: 800, y: -400 }, 1, wide, stage), { scale: 1, x: 500, y: -100 });
});

test("双指：张开到两倍距离就放大两倍，两指中点下的内容跟着中点走", () => {
  assert.deepEqual(moveView(fit, { x: 0, y: 0 }, { x: 50, y: 20 }, 1, wide, stage), { scale: 1, x: 50, y: 20 });
});

test("按钮一档一档跳，适应窗口那一档也算", () => {
  assert.equal(stepScale(0.5, 1, 0.62), 0.62);
  assert.equal(stepScale(0.62, 1, 0.62), 0.67);
  assert.equal(stepScale(0.67, -1, 0.62), 0.62);
  assert.equal(stepScale(1, 1, 0.5), 1.1);
});

test("滚轮缩放到档位之间时，按钮跳到相邻那档；到头就停", () => {
  assert.equal(stepScale(1.3, 1, 0.5), 1.5);
  assert.equal(stepScale(1.3, -1, 0.5), 1.25);
  assert.equal(stepScale(5, 1, 0.5), 5);
  assert.equal(stepScale(0.25, -1, 0.5), 0.25);
  assert.equal(stepScale(0.125, -1, 0.125), 0.125);
  assert.equal(stepScale(0.125, 1, 0.125), 0.25);
});

test("双击、点比例：没放大时到 100%，放大了回到适应窗口", () => {
  assert.equal(toggleScale(0.5, 0.5), 1);
  assert.equal(toggleScale(2, 0.5), 0.5);
  // 用滚轮缩到比适应窗口还小，也算没放大。
  assert.equal(toggleScale(0.3, 0.5), 1);
});

test("本来就不超过 100% 的小图：双击放到 200%，再双击回来", () => {
  assert.equal(toggleScale(1, 1), 2);
  assert.equal(toggleScale(2, 1), 1);
});

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-3, `${actual} ≠ ${expected}`);

test("滚轮：鼠标往上转一格（100px）放大约 1.15 倍，往下缩小同样比例；按行滚动的鼠标也一样", () => {
  near(wheelFactor(-100, 0, false), 1.1487);
  near(wheelFactor(100, 0, false), 0.8706);
  near(wheelFactor(-3, 1, false), 1.1096);
});

test("触控板捏合（带 Ctrl、增量小）灵敏度放大十倍；按住 Ctrl 转鼠标滚轮一次最多两倍", () => {
  near(wheelFactor(-5, 0, true), 1.0718);
  assert.equal(wheelFactor(-100, 0, true), 2);
  assert.equal(wheelFactor(100, 0, true), 0.5);
});

test("没放大时左右滑：横向滑过舞台宽度的 18% 就翻页，往左滑是下一张", () => {
  assert.equal(swipeStep(-200, 0, 1000), 1);
  assert.equal(swipeStep(200, 10, 1000), -1);
});

test("滑得不够、或者主要是竖着滑，弹回不翻页；窄屏上至少滑 48px", () => {
  assert.equal(swipeStep(-150, 0, 1000), 0);
  assert.equal(swipeStep(-200, -250, 1000), 0);
  assert.equal(swipeStep(-40, 0, 200), 0);
  assert.equal(swipeStep(-50, 0, 200), 1);
});

test("能不能拖：图片在某个方向上比舞台大才能拖，刚好一样宽不算", () => {
  const small = { width: 800, height: 600 };
  assert.equal(canPan({ scale: 0.5, x: 0, y: 0 }, wide, stage), false);
  assert.equal(canPan({ scale: 1, x: 0, y: 0 }, wide, stage), true);
  assert.equal(canPan({ scale: 1, x: 0, y: 0 }, small, stage), false);
  assert.equal(canPan({ scale: 2, x: 0, y: 0 }, small, stage), true);
});

test("算不算放大：超过适应窗口才算（没放大时左右滑是翻页）", () => {
  assert.equal(zoomedIn({ scale: 0.5, x: 0, y: 0 }, wide, stage), false);
  assert.equal(zoomedIn({ scale: 0.6, x: 0, y: 0 }, wide, stage), true);
  assert.equal(zoomedIn({ scale: 1, x: 0, y: 0 }, { width: 800, height: 600 }, stage), false);
});

test("比例文字是四舍五入的百分比", () => {
  assert.equal(percentText(0.62), "62%");
  assert.equal(percentText(2 / 3), "67%");
  assert.equal(percentText(1), "100%");
});
