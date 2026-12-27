import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installDirect, installFromFolder, ui } from "./addon-helpers.mjs";
import { pageHost } from "./addon-page-host.mjs";
import { openApp } from "./app.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const tracks = [
  { id: "abcdefghijk", title: "First song", url: "https://www.youtube.com/watch?v=abcdefghijk" },
  { id: "lmnopqrstuv", title: "Second song", url: "https://www.youtube.com/watch?v=lmnopqrstuv" },
];

test("the English YouTube header opens the music player and account settings", async (t) => {
  const app = await openApp(t, { language: "en", sections: { organizations } });
  const read = async (file) =>
    JSON.parse(await readFile(join("addons/youtube-player", file), "utf8"));
  await installDirect(
    app,
    {
      manifest: await read("artifact.json"),
      files: { "panels/player.json": await read("panels/player.json") },
    },
    "local:/synthetic/youtube",
  );
  const view = await app.restart();
  const player = await view.find(
    () => view.doc.querySelector('header.topbar [aria-label="Music player"]'),
    "music player",
  );
  player.click();
  const popover = await view.find(
    () => view.doc.querySelector('.youtube-mini-popover[aria-label="Music player"]'),
    "English player",
  );
  assert.match(popover.textContent, /Choose music to play\./);
  popover.querySelector('[aria-label="YouTube account and playlist settings"]').click();
  const settings = await view.find(
    () => view.doc.querySelector('.youtube-panel [aria-label="YouTube settings"]'),
    "settings toggle",
  );
  settings.click();
  await view.find(
    () => view.doc.querySelector('.youtube-panel [aria-label="YouTube account"]'),
    "account settings",
  );
});

test("AC-18 a song keeps playing after its tab is closed, the header mini player shows the advanced position and pauses it, and the reopened tab shows the same paused position", async (t) => {
  const site = pageHost();
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    sections: { organizations },
    commands: site.commands,
  });
  await app.backend.invoke("save_app_data", {
    key: "youtube-profiles-personal",
    value: [{ id: "space-1", name: "Main account" }],
  });
  await app.backend.invoke("save_app_data", {
    key: "youtube-playlists-personal",
    value: [{ id: "list-1", name: "Focus", tracks }],
  });
  const view = app.view;
  const h = ui(view);
  const w = view.doc.defaultView;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    width: 800,
    height: 600,
    right: 800,
    bottom: 600,
  });
  await cp(join(process.cwd(), "addons/youtube-player"), join(app.root, "fixture-package"), {
    recursive: true,
  });
  await installFromFolder(app, view, h);
  const header = await view.find(
    () => view.doc.querySelector('header.topbar [aria-label="음악 플레이어"]'),
    "header player button",
  );
  await view.click("오늘");
  const box = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(box, "/youtube");
  await view.click("요청 보내기");
  const panel = await view.find(() => view.doc.querySelector(".youtube-panel"), "player panel");
  const listSelect = await view.find(
    () => panel.querySelector('[role="combobox"][aria-label="재생목록"]:not([data-disabled])'),
    "playlist select",
  );
  h.key(listSelect, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Focus"), "Focus playlist")).click();
  const first = await view.find(
    () => panel.querySelector('[aria-label="First song 재생"]'),
    "first track",
  );
  first.click();
  const position = (root) =>
    [...root.querySelectorAll(".youtube-progress > div > span")].map((el) => el.textContent);
  const playing = (root) => root.querySelector('.youtube-player [aria-label="일시정지"]');
  await view.find(() => playing(panel), "playing in the panel");
  const [page] = site.pages();
  assert.equal(page.url, tracks[0].url);
  assert.equal(page.video.paused, false);
  assert.match(panel.querySelector(".youtube-track strong").textContent, /Track abcdefghijk/);
  site.advance(15);
  await view.find(() => position(panel)[0] === "0:15", "position advances while the tab is open");

  await view.click("YouTube 닫기");
  await view.find(() => !h.tabs().includes("YouTube"), "player tab closed");
  assert.ok(panel.isConnected && panel.closest("[hidden]"), "the player stays alive, hidden");
  assert.equal(page.video.paused, false, "closing the tab does not pause the song");
  site.advance(50);
  header.click();
  const mini = await view.find(
    () => view.doc.querySelector('.youtube-mini-popover[aria-label="음악 플레이어"]'),
    "header mini player",
  );
  await view.find(
    () => position(mini)[0] === "1:05",
    "the position kept advancing after the tab closed",
  );
  assert.deepEqual(position(mini), ["1:05", "4:00"]);
  assert.match(mini.textContent, /Main account/);
  (await view.find(() => playing(mini), "mini pause button")).click();
  await view.find(
    () => mini.querySelector('.youtube-player [aria-label="재생"]'),
    "paused in the mini player",
  );
  assert.equal(page.video.paused, true);
  assert.equal(page.video.currentTime, 65);
  site.advance(30);
  h.key(mini, "Escape");
  await view.find(() => !view.doc.querySelector(".youtube-mini-popover"), "mini player closed");

  h.type(box, "/youtube");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("YouTube"), "player tab reopened");
  assert.equal(view.doc.querySelectorAll(".youtube-panel").length, 1);
  assert.ok(!panel.closest("[hidden]"));
  await view.find(
    () => panel.querySelector('.youtube-player [aria-label="재생"]'),
    "paused state in the reopened tab",
  );
  assert.deepEqual(position(panel), ["1:05", "4:00"], "the paused position is the header's");
  assert.equal(site.pages().length, 1, "the same page kept playing; no second tab was opened");
  panel.querySelector('.youtube-player [aria-label="재생"]').click();
  await view.find(() => playing(panel), "resumed from the panel");
  site.advance(5);
  await view.find(() => position(panel)[0] === "1:10", "resumed from the paused position");
  const scripted = site.calls.filter(([name]) => name === "addon_page_script").map(([, r]) => r);
  assert.ok(scripted.length > 0);
  assert.ok(scripted.every((r) => r.org === "yt:personal:space-1" && typeof r.addon === "string"));
});
