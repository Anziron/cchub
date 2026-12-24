// 智能体页的动画检查（12-22 用户：展开收起不能“弹一下弹一下”）：点开、收起、换一行、连着点几行、在右边说一句话，逐帧量五行的
// 上下边、整列的左边、输入框和对话里原来最后一条的位置。一个动作里走过去又走回来的，就是弹了一下：失败、退出码 1；找不到要点的也算失败。
// 经 CDP 连已经打开的 demo 页，用设计仓库的工具跑：
//   tools/worktree-shots.py <工作副本> --check "/?view=agents&agent=laptop/chatgpt&theme=light&pane==1360x860" -- node scripts/fold-check.mjs {port}
const port = process.argv[2] ?? "9333";
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  pending.get(m.id)?.(m);
  pending.delete(m.id);
});
const run = async (body) => {
  const expression = `(async () => { ${body} })()`;
  const m = await new Promise((r) => {
    pending.set(++id, r);
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  const error = m.result?.exceptionDetails;
  if (error) {
    console.error(`失败：${error.exception?.description ?? error.text}`);
    process.exit(1);
  }
  return m.result.result.value;
};

const NAMES = ["直接做", "先问你", "不做", "记忆", "调整", "最后一行的底边", "整列的左边", "输入框", "原来最后一条消息"];
const helpers = `
  const all = (s) => [...document.querySelectorAll(s)];
  const one = (s) => { const el = all(s)[0]; if (!el) throw new Error('找不到 ' + s); return el; };
  const box = (el) => el.getBoundingClientRect();
  const rows = all('.ag-fold'), last = all('.ag-side .column > *').filter((el) => el.offsetHeight).at(-1);
  if (rows.length !== 5 || !last) throw new Error('页面不对：' + rows.length + ' 行，对话' + (last ? '有' : '没有') + '消息');
  const where = () => [...rows.map((el) => box(el).top), box(rows[4]).bottom, box(rows[0]).left, box(one('.ag-side .box')).top, box(last).top];
  const fold = (name) => rows.find((el) => el.querySelector('b').textContent === name).querySelector('summary').click();
  const say = async (text) => {
    const input = one('.ag-side textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    one('.ag-side .send').click();
  };
  const watch = async (ms) => {
    const frames = [where()], until = performance.now() + ms;
    while (performance.now() < until) { await new Promise(requestAnimationFrame); frames.push(where()); }
    return frames;
  };
`;
let failed = false;
/** 几下连着做，每一下单独算：走过的路比两头的距离长出来的一半，就是退回去的那段。 */
async function check(what, ...steps) {
  const runs = await run(`${helpers} const runs = []; ${steps.map(([act, ms]) => `await ${act}; runs.push(await watch(${ms}));`).join(" ")} return runs;`);
  const bounced = runs.flatMap((frames) => NAMES.flatMap((name, i) => {
    const at = frames.map((f) => f[i]);
    const path = at.slice(1).reduce((sum, v, k) => sum + Math.abs(v - at[k]), 0);
    const back = (path - Math.abs(at.at(-1) - at[0])) / 2;
    return back > 1 ? [`${name}退回 ${back.toFixed(1)} 像素：${at.map((v) => v.toFixed(1)).filter((v, k, list) => v !== list[k - 1]).slice(0, 16).join(" ")}`] : [];
  }));
  if (bounced.length) failed = true;
  console.log(`${bounced.length ? "弹了" : "好  "} ${what}（${runs.map((r) => r.length).join(" + ")} 帧）${bounced.map((line) => `\n     ${line}`).join("")}`);
}

const fold = (name, ms = 450) => [`fold('${name}')`, ms];
const say = (text) => [`say('${text}')`, 1300];
for (let i = 0; i < 100 && !(await run("return document.querySelectorAll('.ag-fold').length === 5 && !!document.querySelector('.ag-side .column > *');")); i++) await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 800));
await check("点开“不做”", fold("不做"));
await check("收起“不做”", fold("不做"));
await check("点开“记忆”", fold("记忆"));
await check("从“记忆”换到“直接做”", fold("直接做"));
await check("从“直接做”换到“先问你”", fold("先问你"));
await check("收起“先问你”", fold("先问你"));
// 0.25 秒点一行，真人差不多最快就这样。0.15 秒以内会有几像素来回（浏览器把没走完的那行收得更快），不管。
await check("连着点三行", fold("不做", 250), fold("记忆", 250), fold("直接做"));
await check("说“别让它改代码”", say("别让它改代码"));
await check("说“让它可以改代码”", say("让它可以改代码"));
await check("问它一句", say("登录失败一般从哪查起？"));
ws.close();
if (failed) process.exitCode = 1;
