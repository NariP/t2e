import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "./fixture-host.mjs";
test("fresh simulator and inbox work before optional YouTube install; an imported playlist keeps its position through navigation and header pause", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-defaults-"));
  const own = cleanupProfile(t, dir);
  const root = join(dir, "profile");
  const backup = join(dir, "legacy");
  await mkdir(root);
  await mkdir(backup);
  await writeFile(join(root, "fixture-marker"), "synthetic");
  await writeFile(join(backup, "fixture-marker"), "synthetic");
  const source = new DatabaseSync(join(backup, "workspace.sqlite"));
  source.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  source.close();
  const contents = JSON.stringify([
    {
      id: "music",
      name: "Imported playlist",
      tracks: [
        { id: "abcdefghijk", title: "Imported track" },
        { id: "lmnopqrstuv", title: "Next imported track" },
      ],
    },
  ]);
  await writeFile(join(backup, "app-youtube-playlists-hobby.json"), contents);
  const backend = own(host(buildFixtureBinary("maintenance-fixture"), root));
  const ui = mountDesktop(await buildDesktop(), {
    invoke: (command, args) =>
      command === "onboarding_connect"
        ? Promise.resolve(null)
        : command === "onboarding_candidates"
          ? Promise.resolve([])
          : backend.invoke(command, args),
  });
  t.after(ui.close);
  await ui.click("Simulator");
  await ui.field("Working organization", "personal");
  await ui.find(
    () => ui.doc.querySelector('[aria-label="Simulator controls"]'),
    "default simulator",
  );
  assert.ok(!ui.doc.querySelector('button[aria-label="YouTube"]'));
  await ui.click("Close panel");
  const conn = await backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: randomUUID(),
      context: { organization: "personal" },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "master-test",
          name: "Source for master",
          version: "1.0.0",
          kind: "connector",
          baseUrl: "https://fixture.example",
          actions: [
            { id: "read", operation: "read", title: "Notifications", path: "/notifications" },
          ],
        },
        files: {},
      },
    },
  });
  await ui.click("Inbox");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "inbox organization loaded",
  );
  await ui.field("Inbox organization", "personal");
  await ui.click("Manage sources");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === conn.id),
    "scoped connector choices",
  );
  await ui.field("Connector", conn.id);
  await ui.click("Register source");
  await ui.click("Sync · Source for master");
  await ui.find(() => ui.doc.body.textContent.includes("Release review"), "one real inbox item");
  assert.ok(
    ![...ui.doc.querySelectorAll("button")].some((v) =>
      ["YouTube", "Player"].includes(v.textContent),
    ),
  );
  await ui.click("Connections");
  await ui.click("Codex");
  await ui.click("English");
  await ui.click("Import a backup");
  await ui.find(() => ui.doc.body.textContent.includes("playlist"), "preview of original playlist");
  await ui.click("Copy workspace data");
  await ui.find(() => ui.doc.body.textContent.includes("New items copied"), "playlist import");
  assert.equal(backend.calls.filter((c) => c.command === "youtube_library").length, 0);
  await cp("addons/youtube-player", join(root, "fixture-package"), { recursive: true });
  await ui.click("Library");
  await ui.click("Open local package");
  await ui.click("Install package");
  const w = ui.doc.defaultView;
  await ui.click("YouTube");
  const lib = await ui.find(
    () => ui.doc.querySelector('iframe[title="YouTube library"]'),
    "player library",
  );
  await ui.find(
    () => backend.calls.some((c) => c.command === "youtube_library"),
    "native collection",
  );
  let library;
  lib.contentWindow.postMessage = (m) => {
    if (m.op === "state") library = m.lists;
  };
  const post = (source, data, origin) =>
    w.dispatchEvent(new w.MessageEvent("message", { source, origin, data }));
  const iframe = (op, fields) =>
    post(lib.contentWindow, { channel: "t2e.youtube.v1", op, ...fields }, "null");
  iframe("ready");
  await ui.find(() => library?.find((v) => v.name === "Imported playlist"), "imported library");
  iframe("play", { id: library[0].id, index: 0 });
  const frame = await ui.find(
    () => ui.doc.querySelector('iframe[title="YouTube playback"]'),
    "playback",
  );
  assert.match(frame.src, /abcdefghijk/);
  const origin = "https://www.youtube-nocookie.com";
  const sample = (now, state, from = origin) =>
    post(
      frame.contentWindow,
      JSON.stringify({ event: "infoDelivery", info: { currentTime: now, playerState: state } }),
      from,
    );
  sample(13, 1);
  await ui.find(() => ui.doc.body.textContent.includes("0:13"), "playing time");
  await ui.click("Workspace");
  await ui.click("Close panel");
  assert.equal(ui.doc.querySelector('iframe[title="YouTube playback"]'), frame);
  sample(987, 1, "https://other.invalid");
  sample(22, 1);
  await ui.find(
    () => ui.doc.body.textContent.includes("0:22"),
    "time continued while panel closed",
  );
  assert.ok(!ui.doc.body.textContent.includes("16:27"));
  const commands = [];
  frame.contentWindow.postMessage = (raw, to) => {
    const data = JSON.parse(raw);
    commands.push({ func: data.func, to });
    if (data.func === "pauseVideo") sample(23, 2);
  };
  const pause = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("#media-controls header button")].find(
        (b) => b.textContent === "Pause",
      ),
    "pause in app header",
  );
  pause.click();
  await ui.find(() => ui.doc.body.textContent.includes("Paused · 0:23"), "header paused time");
  assert.ok(commands.some((c) => c.func === "pauseVideo" && c.to === origin));
  await ui.click("YouTube");
  await ui.find(() => ui.doc.querySelector('iframe[title="YouTube library"]'), "reopened library");
  assert.equal(ui.doc.querySelector('iframe[title="YouTube playback"]'), frame);
  assert.ok(ui.doc.body.textContent.includes("Paused · 0:23"));
  await ui.click("Next");
  await ui.find(() => new URL(frame.src).pathname === "/embed/lmnopqrstuv", "next restored track");
  await ui.click("Stop");
  assert.equal(ui.doc.querySelector('iframe[title="YouTube playback"]'), null);
  assert.equal(await readFile(join(backup, "app-youtube-playlists-hobby.json"), "utf8"), contents);
});
