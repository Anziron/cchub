// 大图查看器检查（由 zoom-check.ps1 调用）：经 CDP 连无头 Edge 上的 demo，真实发滚轮、拖动、双击、按键和触屏手势，
// 按图片的位置和大小判定。期望：
// - 打开时适应窗口，居中，比例文字对得上；
// - 滚轮以鼠标处为中心缩放（那一点下面的图片内容不动）；放大后拖动跟手，拖到黑底松手也不关闭；
// - 双击在适应窗口和 100% 之间切换；+ − 按钮、比例按钮、= - 0 键生效；→ 翻页后回到适应窗口；点黑底关闭；
// - 触屏（手机尺寸）：双指张开放大、放大后单指拖动不翻页、双击复原、没放大时滑过一段翻页、滑得少弹回；
// - 输入框里粘贴的截图用同一个查看器，能翻页。
// 截图存 .cc/shots/zoom-*.jpg（文件名带时间，避开挂载缓存）。
import { mkdirSync, writeFileSync } from "node:fs";

const port = process.argv[2] ?? "9334";
const base = `http://127.0.0.1:${process.argv[3] ?? "5199"}`;
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
// 页面返回的 null 要原样带回来（查看器关了时 read() 是 null），不能用 ?? 接异常说明，否则 null 变成 undefined。
const run = async (expr) => {
  const m = await send("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? "页面脚本出错");
  return m.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? `：${detail}` : ""}`);
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// 查看器的状态：图片和放图区域的位置大小（CSS 像素）、原图尺寸、比例文字、第几张。
const read = () => run(`
  const v = document.querySelector('.image-viewer');
  if (!v) return null;
  const img = v.querySelector('.viewer-room img');
  if (!img || !img.style.width) return { open: true, ready: false };
  const r = img.getBoundingClientRect(), room = v.querySelector('.viewer-room').getBoundingClientRect();
  return { open: true, ready: true, x: r.x, y: r.y, w: r.width, h: r.height,
    room: { x: room.x, y: room.y, w: room.width, h: room.height }, nw: img.naturalWidth, nh: img.naturalHeight,
    pct: v.querySelector('.viewer-zoom .pct')?.textContent ?? '', count: v.querySelector('.viewer-bar em')?.textContent ?? '',
    panning: !!v.querySelector('.viewer-stage.panning') };`);
const scaleOf = (s) => s.w / s.nw;
const fitOf = (s) => Math.min(1, s.room.w / s.nw, s.room.h / s.nh);
const pctOf = (scale) => `${Math.round(scale * 100)}%`;
const center = (s) => [s.x + s.w / 2, s.y + s.h / 2];
const waitReady = async () => {
  for (let i = 0; i < 100; i++) {
    const s = await read();
    if (s?.ready) return s;
    await sleep(100);
  }
  return null;
};
const open = async (query) => {
  await send("Page.navigate", { url: `${base}/${query}` });
  return waitReady();
};
const shot = async (name) => {
  await sleep(400); // 等查看器的淡入（.16s）和缩放过渡（.2s）走完，不然截到半透明的
  const m = await send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
  if (!m.result?.data) return;
  mkdirSync(".cc/shots", { recursive: true });
  const file = `.cc/shots/zoom-${name}-${Date.now()}.jpg`;
  writeFileSync(file, Buffer.from(m.result.data, "base64"));
  console.log(`  截图 ${file}`);
};

// 鼠标和键盘
const mouse = (type, x, y, pressed) =>
  send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !pressed ? "none" : "left", buttons: pressed ? 1 : 0, clickCount: 1 });
const click = async (x, y) => { await mouse("mousePressed", x, y, true); await mouse("mouseReleased", x, y, false); };
const dblclick = async (x, y) => { await click(x, y); await sleep(60); await click(x, y); };
const drag = async (x0, y0, x1, y1, steps = 10) => {
  await mouse("mouseMoved", x0, y0, false);
  await mouse("mousePressed", x0, y0, true);
  for (let i = 1; i <= steps; i++) await mouse("mouseMoved", x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, true);
  await mouse("mouseReleased", x1, y1, false);
};
const wheel = (x, y, deltaY) => send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
const KEYS = { "=": ["Equal", 187], "-": ["Minus", 189], "0": ["Digit0", 48], ArrowRight: ["ArrowRight", 39], Escape: ["Escape", 27] };
const key = async (k) => {
  const [code, vk] = KEYS[k];
  const text = k.length === 1 ? k : undefined;
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
};
const clickButton = async (selector) => {
  const at = await run(`const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`);
  if (at) await click(at[0], at[1]);
  return !!at;
};

// 触屏
const touch = (type, points) => send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i, radiusX: 1, radiusY: 1, force: 1 })) });
const fingers = async (from, to, steps = 10) => {
  await touch("touchStart", from);
  for (let i = 1; i <= steps; i++) await touch("touchMove", from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / steps, y + ((to[k][1] - y) * i) / steps]));
  await touch("touchEnd", []);
};
const tap = async (x, y) => { await touch("touchStart", [[x, y]]); await touch("touchEnd", []); };

// ---------- 电脑：鼠标和键盘 ----------
await send("Page.enable");
let s0 = await open("?s=photos&theme=dark&pane=&click=.log-images.peek%20.log-thumb%20button");
if (!s0) {
  console.log("✗ 大图没有打开（demo ?s=photos 点缩略图）");
  process.exit(1);
}
const fit0 = fitOf(s0);
check(near(scaleOf(s0), fit0, 0.005) && s0.pct === pctOf(fit0), "打开时适应窗口", `${s0.pct}（原图 ${s0.nw}×${s0.nh}，放图区域 ${Math.round(s0.room.w)}×${Math.round(s0.room.h)}）`);
check(near(s0.x + s0.w / 2, s0.room.x + s0.room.w / 2, 1) && near(s0.y + s0.h / 2, s0.room.y + s0.room.h / 2, 1), "图片在放图区域居中");
await shot("desktop-fit");

// 窗口变小再复原：适应窗口的比例跟着变；放大到 100% 的保持倍数。
await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 560, deviceScaleFactor: 1, mobile: false });
await sleep(300);
const r1 = await read();
await send("Emulation.clearDeviceMetricsOverride");
await sleep(300);
const r2 = await read();
check(near(scaleOf(r1), fitOf(r1), 0.005) && fitOf(r1) < fit0 - 0.05 && near(scaleOf(r2), fit0, 0.005), "窗口变小、复原时适应比例跟着变", `${s0.pct} → ${r1.pct} → ${r2.pct}`);
await dblclick(...center(r2));
await sleep(350);
await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 560, deviceScaleFactor: 1, mobile: false });
await sleep(300);
const r3 = await read();
await send("Emulation.clearDeviceMetricsOverride");
await key("0");
await sleep(350);
check(near(scaleOf(r3), 1, 0.005) && near(scaleOf(await read()), fit0, 0.005), "放大后窗口变小，倍数不变", r3.pct);

// 滚轮：在图片横向正中、竖向 35% 处往上转三格。图片比舞台窄时横向总是居中，所以只看竖向那一点有没有动。
const px = s0.x + s0.w / 2, py = s0.y + s0.h * 0.35;
for (let i = 0; i < 3; i++) await wheel(px, py, -100);
await sleep(150);
let s1 = await read();
const ratio = scaleOf(s1) / scaleOf(s0);
check(near(ratio, 1.1487 ** 3, 0.03), "滚轮往上三格放大约 1.52 倍", `${s0.pct} → ${s1.pct}`);
check(near((py - s1.y) / s1.h, 0.35, 0.005), "滚轮以鼠标处为中心", `鼠标下的位置 ${((py - s1.y) / s1.h * 100).toFixed(1)}%（应为 35%）`);
await shot("desktop-wheel");

// 拖动：竖向能拖（图片比舞台高），往下拖 100px。
let [cx, cy] = center(s1);
await drag(cx, cy, cx, cy + 100);
await sleep(80);
let s2 = await read();
check(s2?.open && near(s2.y - s1.y, 100, 2) && !s2.panning, "放大后拖动跟手", `图片下移 ${s2 ? Math.round(s2.y - s1.y) : "-"}px（应为 100）`);
// 拖到左边黑底再松手：不能当成点击关掉。
[cx, cy] = center(s2);
await drag(cx, cy, s2.room.x + 20, s2.room.y + 30);
await sleep(80);
let s3 = await read();
check(!!s3?.open, "拖到黑底松手不关闭");

// 双击：放大了 → 适应窗口；再双击 → 100%。
[cx, cy] = center(s3);
await dblclick(cx, cy);
await sleep(350);
let s4 = await read();
check(near(scaleOf(s4), fit0, 0.005), "放大时双击回到适应窗口", s4.pct);
[cx, cy] = center(s4);
await dblclick(cx, cy - s4.h * 0.2);
await sleep(350);
let s5 = await read();
check(near(scaleOf(s5), 1, 0.005) && s5.pct === "100%", "没放大时双击到 100%", s5.pct);

// 按钮：+ → 110%，− → 100%，点比例 → 适应窗口。
await clickButton('.viewer-zoom button[aria-label="放大"]');
await sleep(350);
const b1 = (await read()).pct;
await clickButton('.viewer-zoom button[aria-label="缩小"]');
await sleep(350);
const b2 = (await read()).pct;
await clickButton(".viewer-zoom .pct");
await sleep(350);
const b3 = await read();
check(b1 === "110%" && b2 === "100%" && near(scaleOf(b3), fit0, 0.005), "缩放条的 + − 和比例按钮", `${b1} → ${b2} → ${b3.pct}`);
const minusDisabled = await run(`return document.querySelector('.viewer-zoom button[aria-label="缩小"]').disabled`);

// 键盘：= 两次往上两档，- 一次往下一档，0 复原。档位按方案：同 ChatGPT 桌面端，适应窗口那一档也算。
const ladder = [...new Set([0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, fit0])].sort((a, b) => a - b);
const at0 = ladder.indexOf(fit0);
await key("=");
await key("=");
await sleep(350);
const k1 = (await read()).pct;
await key("-");
await sleep(350);
const k2 = (await read()).pct;
await key("0");
await sleep(350);
const k3 = await read();
check(k1 === pctOf(ladder[at0 + 2]) && k2 === pctOf(ladder[at0 + 1]) && near(scaleOf(k3), fit0, 0.005), "= - 0 键", `${b3.pct} → ${k1} → ${k2} → ${k3.pct}`);
check(minusDisabled === false || fit0 <= 0.25, "适应窗口时“缩小”还能往下（最小 25%）");

// 翻页：先放大，→ 到下一张后回到适应窗口。
await key("=");
await sleep(300);
await key("ArrowRight");
await sleep(150);
const n1 = await waitReady();
check(n1.count !== s0.count && near(scaleOf(n1), fitOf(n1), 0.005), "→ 翻页后回到适应窗口", `${s0.count} → ${n1.count}，${n1.pct}`);

// 点黑底（放图区域里、图片左边）关闭。
await click(n1.room.x + 30, n1.room.y + 60);
await sleep(200);
check((await read()) === null, "点黑底关闭");

// ---------- 输入框里粘贴的截图：同一个查看器 ----------
const c0 = await open("?s=images&theme=light&pane=&click=.img-chip%20.img-open");
check(!!c0 && c0.pct !== "" && /1 \/ 2/.test(c0.count), "输入框截图打开同一个查看器", c0 ? `${c0.count}，${c0.pct}` : "没打开");
if (c0) {
  await shot("composer");
  await key("ArrowRight");
  await sleep(200);
  const c1 = await waitReady();
  check(/2 \/ 2/.test(c1?.count ?? ""), "输入框截图之间能翻页", c1?.count);
  await key("Escape");
  await sleep(200);
  check((await read()) === null, "Esc 关闭");
}

// ---------- 手机：触屏手势 ----------
await send("Emulation.setDeviceMetricsOverride", { width: 420, height: 860, deviceScaleFactor: 1, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
let t0 = await open("?s=photos&theme=dark&pane=&click=.log-images.peek%20.log-thumb%20button");
if (!t0) {
  console.log("✗ 手机尺寸下大图没有打开");
  process.exit(1);
}
const tfit = fitOf(t0);
check(near(scaleOf(t0), tfit, 0.005), "手机尺寸打开时适应窗口", `${t0.pct}，${t0.count}`);
await shot("phone-fit");

// 双指从相距 80px 张开到 200px：放大 2.5 倍。
let [tx, ty] = center(t0);
await fingers([[tx - 40, ty], [tx + 40, ty]], [[tx - 100, ty], [tx + 100, ty]]);
await sleep(100);
let t1 = await read();
check(near(scaleOf(t1) / scaleOf(t0), 2.5, 0.08), "双指张开放大", `${t0.pct} → ${t1.pct}`);
await shot("phone-pinch");

// 放大后单指往左上拖：图片跟着走，不翻页。
[tx, ty] = [210, 400];
await fingers([[tx, ty]], [[tx - 60, ty - 80]]);
await sleep(100);
let t2 = await read();
check(t2.count === t0.count && near(t2.x - t1.x, -60, 3) && near(t2.y - t1.y, -80, 3), "放大后单指拖动、不翻页", `移动 (${Math.round(t2.x - t1.x)}, ${Math.round(t2.y - t1.y)})`);

// 双击（两下轻点）回到适应窗口。
await tap(210, 400);
await sleep(80);
await tap(210, 400);
await sleep(350);
let t3 = await read();
check(near(scaleOf(t3), tfit, 0.005), "触屏双击回到适应窗口", t3.pct);

// 没放大：滑得少弹回，滑过一段翻页。
[tx, ty] = center(t3);
await fingers([[tx + 15, ty]], [[tx - 15, ty]]);
await sleep(350);
let t4 = await read();
check(t4.count === t0.count && near(t4.x, t3.x, 1), "滑得少弹回", `位置差 ${Math.round(t4.x - t3.x)}px`);
await fingers([[tx + 110, ty]], [[tx - 110, ty]]);
await sleep(150);
const t5 = await waitReady();
check(t5.count !== t0.count, "没放大时左滑翻到下一张", `${t0.count} → ${t5.count}`);

ws.close();
console.log(failed ? `\n${failed} 项没通过` : "\n全部通过");
process.exit(failed ? 1 : 0);
