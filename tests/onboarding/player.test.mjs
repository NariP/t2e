import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
import { embedSource, videoId } from "../../src/features/youtube/player.ts";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";

test("player accepts allowlisted video/list IDs and never treats track URLs as web content", () => {
  assert.equal(videoId("https://youtu.be/abcdefghijk"), "abcdefghijk");
  assert.equal(videoId("https://www.youtube.com/watch?v=abcdefghijk"), "abcdefghijk");
  for (const u of [
    "javascript:alert(1)",
    "https://not-youtube.invalid/watch?v=abcdefghijk",
    "https://u@youtube.com/watch?v=abcdefghijk",
  ])
    assert.equal(videoId(u), null);
  assert.match(
    embedSource({ index: 0, tracks: [{ id: "abcdefghijk" }], remote: null }),
    /^https:\/\/www.youtube-nocookie.com\/embed\/abcdefghijk\?/,
  );
  assert.equal(
    embedSource({ index: 0, tracks: [{ id: "https://other.invalid" }], remote: "//bad" }),
    null,
  );
});
test("an installed reviewed player opens imported tracks; closing the panel keeps the same media iframe", async () => {
  const manifest = JSON.parse(await readFile("addons/youtube-player/artifact.json", "utf8"));
  const panel = JSON.parse(await readFile("addons/youtube-player/panels/player.json", "utf8"));
  const item = {
    id: "test-addon",
    origin: "local:fixture",
    bundle: { manifest, files: { "panels/player.json": panel } },
  };
  const calls = [];
  const rows = [
    {
      id: "legacy-id",
      name: "Restored",
      remote: null,
      profile: null,
      tracks: [{ id: "abcdefghijk", title: "Restored song" }],
    },
  ];
  let list = [];
  const ui = mountDesktop(await buildDesktop(), {
    async invoke(op, data) {
      calls.push(op);
      if (op === "artifact_library") {
        assert.equal(data.request.op, "list");
        return list;
      }
      if (op === "read_profile_section" || op === "release_status") return null;
      if (op === "youtube_library") {
        assert.deepEqual({ ...data.request }, { op: "list" });
        assert.equal(data.organization, "personal");
        return rows;
      }
      throw new Error(op);
    },
  });
  try {
    await ui.button("Codex");
    assert.equal(ui.doc.querySelector('iframe[title="YouTube library"]'), null);
    assert.equal(calls.includes("youtube_library"), false);
    list = [item];
    const w = ui.doc.defaultView;
    w.dispatchEvent(new w.Event("t2e:addons"));
    await ui.click("YouTube");
    const frame = await ui.find(
      () => ui.doc.querySelector('iframe[title="YouTube library"]'),
      "library",
    );
    await ui.find(() => calls.includes("youtube_library"), "imported library lookup");
    let received;
    frame.contentWindow.postMessage = (message) => {
      if (message.op === "state") received = message.lists;
    };
    w.dispatchEvent(
      new w.MessageEvent("message", {
        source: frame.contentWindow,
        origin: "null",
        data: { channel: "t2e.youtube.v1", op: "ready" },
      }),
    );
    await ui.find(
      () => received?.some((item) => item.name === "Restored"),
      "visible imported playlist",
    );
    const send = (source, origin) =>
      w.dispatchEvent(
        new w.MessageEvent("message", {
          source,
          origin,
          data: { channel: "t2e.youtube.v1", op: "play", id: "legacy-id" },
        }),
      );
    send(w, "null");
    send(frame.contentWindow, "https://other.invalid");
    assert.equal(ui.doc.querySelector('iframe[title="YouTube playback"]'), null);
    send(frame.contentWindow, "null");
    const player = await ui.find(
      () => ui.doc.querySelector('iframe[title="YouTube playback"]'),
      "player",
    );
    assert.match(player.src, /youtube-nocookie\.com\/embed\/abcdefghijk/);
    await ui.click("Close panel");
    await ui.find(
      () => !ui.doc.querySelector('iframe[title="YouTube library"]'),
      "minimized panel",
    );
    assert.equal(ui.doc.querySelector('iframe[title="YouTube playback"]'), player);
    await ui.click("Stop");
  } finally {
    ui.close();
  }
});
test("sandboxed playlist UI treats titles as plain text and emits a scoped play action", async () => {
  const html = await readFile("public/youtube-player/index.html", "utf8");
  const code = await readFile("public/youtube-player/panel.js", "utf8");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://fixture.invalid/" });
  const w = dom.window;
  const actions = [];
  w.postMessage = (message) => actions.push(message);
  try {
    new Script(code).runInContext(dom.getInternalVMContext());
    w.dispatchEvent(
      new w.MessageEvent("message", {
        source: w,
        data: {
          channel: "t2e.youtube.v1",
          op: "state",
          lists: [
            { id: "l", name: "Restored", tracks: [{ id: "abcdefghijk", title: "<img src=x>" }] },
          ],
        },
      }),
    );
    assert.equal(w.document.querySelectorAll("img").length, 0);
    const track = [...w.document.querySelectorAll("button")].find(
      (x) => x.textContent === "<img src=x>",
    );
    assert.ok(track);
    track.click();
    assert.deepEqual(
      { ...actions.at(-1) },
      { channel: "t2e.youtube.v1", op: "play", id: "l", index: 0 },
    );
  } finally {
    dom.window.close();
  }
});
