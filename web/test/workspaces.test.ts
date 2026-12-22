// 新会话页的“设备 ▾ 项目 ▾”（用户 12-22：设备是设备、项目是项目），见 src/workspaces.ts。
// 运行：cd web && node --test test/workspaces.test.ts
import { fakeHub, sessionInfo, storage } from "./fakeStore.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mergeWorkspaces, projectsOn } from "../src/workspaces.ts";
import { Store } from "../src/store.ts";

beforeEach(() => storage.clear());

const DAY = 86_400;
const NOW = 1_800_000_000;
const used = (cwd: string | undefined, daysAgo: number) => ({ id: "x", cwd, updated: NOW - daysAgo * DAY });

test("用过的目录并进本机记着的，最近用过的在前；会话被清理了还在，60 天没用过的丢掉；/tmp 下的不记", () => {
  const first = mergeWorkspaces({}, [used("/mnt/laptop/d/app", 1), used("/mnt/laptop/d/shop", 0), used("/mnt/laptop/d/app", 5), used("/tmp/x/y", 0), used(undefined, 0)], NOW);
  assert.deepEqual(Object.keys(first), ["/mnt/laptop/d/shop", "/mnt/laptop/d/app"]);
  assert.equal(first["/mnt/laptop/d/app"], NOW - DAY, "按最近的一次算");
  const later = mergeWorkspaces(first, [used("/root/notes", -30)], NOW + 30 * DAY);
  assert.deepEqual(Object.keys(later), ["/root/notes", "/mnt/laptop/d/shop", "/mnt/laptop/d/app"]);
  assert.deepEqual(Object.keys(mergeWorkspaces(later, [], NOW + 60 * DAY)), ["/root/notes"]);
});

test("一台设备上用过的项目，先后照旧；同名的写上级目录，分得开", () => {
  const all = ["/mnt/laptop/d/work/app", "/mnt/desktop/d/app", "/mnt/laptop/e/app", "/root/notes", "/mnt/laptop/d/shop"];
  assert.deepEqual(projectsOn(all, "laptop"), [
    { cwd: "/mnt/laptop/d/work/app", project: "app", hint: "d/work" },
    { cwd: "/mnt/laptop/e/app", project: "app", hint: "e" },
    { cwd: "/mnt/laptop/d/shop", project: "shop", hint: "" },
  ]);
  assert.deepEqual(projectsOn(all, "服务器").map((p) => p.cwd), ["/root/notes"]);
  assert.deepEqual(projectsOn(all, ""), []);
});

function setup() {
  const hub = fakeHub();
  const store = new Store(hub.hub);
  hub.emit({ type: "sessions", sessions: [
    sessionInfo("a", false, { cwd: "/mnt/laptop/d/app", active: Date.now() / 1000 - 300 }), sessionInfo("b", false, { cwd: "/mnt/laptop/d/shop", active: Date.now() / 1000 - 100 }),
    sessionInfo("c", false, { cwd: "/root/notes", active: Date.now() / 1000 - 200 }),
  ] });
  return { hub, store };
}

test("换设备：自动选上这台最近用过的项目；一个都没用过就直接打开它的文件夹，没选就还是原来的", () => {
  const { hub, store } = setup();
  store.chooseDevice("laptop");
  assert.equal(store.cwd, "/mnt/laptop/d/shop");
  store.chooseDevice("服务器");
  assert.equal(store.cwd, "/root/notes");
  assert.equal(store.showWorkspace, false);
  store.chooseDevice("desktop");
  assert.equal(store.showWorkspace, true);
  assert.deepEqual(hub.of("browse").at(-1), { type: "browse", device: "desktop", path: null }, "不用再从设备列表点一次");
  store.closeWorkspace();
  assert.equal(store.cwd, "/root/notes");
  store.openWorkspace("服务器");
  assert.equal(hub.of("browse").at(-1).device, "@server");
});

test("从文件夹里新选的项目马上进列表；点已经用过的不改先后（不然按钮会在鼠标底下换位置）", () => {
  const { store } = setup();
  store.chooseWorkspace("/mnt/laptop/d/new");
  assert.deepEqual(store.recentWorkspaces(), ["/mnt/laptop/d/new", "/mnt/laptop/d/shop", "/root/notes", "/mnt/laptop/d/app"]);
  store.chooseWorkspace("/mnt/laptop/d/app");
  assert.deepEqual(store.recentWorkspaces(), ["/mnt/laptop/d/new", "/mnt/laptop/d/shop", "/root/notes", "/mnt/laptop/d/app"]);
  assert.deepEqual(new Store(fakeHub().hub).recentWorkspaces()[0], "/mnt/laptop/d/new", "记在本机，重开还在");
});
