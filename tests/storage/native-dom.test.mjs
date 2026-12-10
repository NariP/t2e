import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";

test("desktop maintenance invokes native selection, preserves shared attachments and saves sleep times", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "maintenance-dom-"));
  const own = cleanupProfile(t, parent);
  const profile = join(parent, "profile");
  const cache = join(profile, "managed", "cache");
  await mkdir(cache, { recursive: true });
  await writeFile(join(profile, "fixture-marker"), "synthetic");
  await writeFile(join(cache, "search.bin"), "cache");
  await writeFile(join(cache, "stay.bin"), "stay");
  const binary = buildFixtureBinary("maintenance-fixture");
  const backend = own(host(binary, profile));
  const call = backend.invoke;
  const space = await call("workspace_mutate", {
    request: { kind: "newBot", name: "Test bot", org: "personal" },
  });
  const fresh = async (title) =>
    (await call("workspace_mutate", { request: { kind: "newThread", space: space.id, title } })).id;
  const one = await fresh("Archive one");
  const two = await fresh("Archive two");
  async function attach(thread, name, bytes) {
    const id = await call("media_begin", { thread, name });
    await call("media_append", { id, offset: 0, bytes });
    return call("media_finish", { id, size: bytes.length });
  }
  const shared = await attach(one, "both.png", [3, 1, 4]);
  await attach(two, "both.png", [3, 1, 4]);
  await attach(one, "exclusive.png", [2, 7]);
  await call("workspace_mutate", { request: { kind: "archiveThread", id: one, archived: true } });
  await call("workspace_mutate", { request: { kind: "archiveThread", id: two, archived: true } });
  let installed = 0;
  const frontend = {
    async invoke(command, args) {
      if (command === "release_status") return "0.2.0";
      if (command === "release_install") {
        installed += 1;
        return null;
      }
      return call(command, args);
    },
  };
  const ui = mountDesktop(await buildDesktop(), frontend);
  t.after(ui.close);
  await ui.click("Storage");
  const label = async (text) =>
    ui.find(
      () =>
        [...ui.doc.querySelectorAll("label")]
          .find((el) => el.textContent.includes(text))
          ?.querySelector("input"),
      text,
    );
  (await label("search.bin")).click();
  await ui.click("Review cleanup");
  await ui.find(() => ui.doc.querySelector('[aria-label="Cleanup preview"]'), "cleanup preview");
  await ui.click("Cancel");
  assert.equal(await readFile(join(cache, "search.bin"), "utf8"), "cache");
  await ui.click("Review cleanup");
  await ui.click("Confirm cleanup");
  await ui.find(
    () =>
      ![...ui.doc.querySelectorAll("label")].some((el) => el.textContent.includes("search.bin")),
    "confirmed deletion",
  );
  await assert.rejects(stat(join(cache, "search.bin")), { code: "ENOENT" });
  assert.equal(await readFile(join(cache, "stay.bin"), "utf8"), "stay");
  (await label("Archive one")).click();
  await ui.click("Review conversations");
  await ui.find(
    () => [...ui.doc.querySelectorAll("li")].some((el) => el.textContent.includes("exclusive.png")),
    "exclusive media",
  );
  assert.ok(![...ui.doc.querySelectorAll("li")].some((el) => el.textContent.includes("both.png")));
  await ui.click("Remove conversations");
  await ui.find(
    () =>
      ![...ui.doc.querySelectorAll("label")].some((el) => el.textContent.includes("Archive one")),
    "archived cleanup",
  );
  assert.deepEqual(
    await call("media_chunk", { thread: two, digest: shared.digest, index: 0 }),
    [3, 1, 4],
  );
  (await label("During a daily schedule")).click();
  await ui.click("Save schedule");
  await ui.find(() => backend.calls.some((c) => c.command === "sleep_save"), "schedule at host");
  assert.deepEqual((await call("sleep_settings")).settings, {
    duringWork: true,
    window: { start: 1380, end: 420 },
  });
  await ui.field("Manual mode", "display");
  await ui.find(
    () =>
      backend.calls.some(
        (c) => c.command === "sleep_manual" && c.args.mode === "display" && c.args.hour,
      ),
    "one-hour display mode",
  );
  await ui.field("Manual mode", "mac");
  await ui.find(
    () => backend.calls.some((c) => c.command === "sleep_manual" && c.args.mode === "mac"),
    "manual system-only mode",
  );
  await ui.field("Manual mode", "off");
  await ui.find(
    () => backend.calls.some((c) => c.command === "sleep_manual" && c.args.mode === "off"),
    "restore automatic power policy",
  );
  await ui.click("Update to v0.2.0");
  await ui.find(
    () => !ui.doc.body.textContent.includes("Update to v0.2.0"),
    "single update action",
  );
  assert.equal(installed, 1);
  const active = await fresh("Materials");
  await ui.click("Workspace");
  await ui.click("Test bot");
  await ui.click("Materials");
  const input = await ui.find(
    () => ui.doc.querySelector('input[type="file"]'),
    "attachment picker",
  );
  const w = ui.doc.defaultView;
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  const urls = new Map();
  let serial = 0;
  w.URL.createObjectURL = (blob) => {
    const url = `blob:fixture/${++serial}`;
    urls.set(url, blob);
    return url;
  };
  w.URL.revokeObjectURL = (url) => urls.delete(url);
  const files = ["one.png", "two.png", "three.png"].map(
    (name, i) => new w.File([Uint8Array.from([12, i])], name, { type: "image/png" }),
  );
  Object.defineProperty(input, "files", { value: [files[0]] });
  input.dispatchEvent(new w.Event("change", { bubbles: true }));
  await ui.button("one.png · 2 B");
  for (const [i, kind, slot] of [
    [1, "paste", "clipboardData"],
    [2, "drop", "dataTransfer"],
  ]) {
    const event = new w.Event(kind, { bubbles: true, cancelable: true });
    Object.defineProperty(event, slot, { value: { files: [files[i]] } });
    ui.doc.querySelector("textarea").dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await ui.button(`${files[i].name} · 2 B`);
  }
  assert.equal((await call("media_list", { thread: active })).length, 3);
  await ui.click("one.png · 2 B");
  const image = await ui.find(
    () => ui.doc.querySelector('dialog[open] img[alt="one.png"]'),
    "image viewer",
  );
  assert.deepEqual(Array.from(new Uint8Array(await urls.get(image.src).arrayBuffer())), [12, 0]);
  await ui.click("Zoom in");
  await ui.find(() => image.style.width === "125%", "image zoom");
  await ui.click("Fit to window");
  await ui.find(() => image.style.width === "100%", "fit");
  for (let i = 0; i < 28; i++) await ui.click("Zoom in");
  await ui.find(() => image.style.width === "800%", "maximum zoom");
  assert.ok(
    [...ui.doc.querySelectorAll("button")].find((el) => el.textContent === "Zoom in").disabled,
  );
  await ui.click("Next");
  await ui.find(() => ui.doc.querySelector('dialog img[alt="two.png"]'), "next material");
  await ui.click("Keep in panel");
  await ui.find(
    () => ui.doc.querySelector('aside[aria-label="Pinned material"] img[alt="two.png"]'),
    "pinned material",
  );
  await ui.click("Unpin");
  const beforeChat = backend.calls.length;
  await ui.field("Message", "매일 23시부터 다음 날 7시까지 깨워 둬");
  await ui.click("Send");
  await ui.find(
    () =>
      backend.calls
        .slice(beforeChat)
        .some((c) => c.command === "sleep_save" && c.args.settings.window?.start === 1380),
    "chat to sleep settings",
  );
  await ui.click("Storage");
  const from = await label("From");
  const until = await label("Until");
  assert.equal(from.value, "23:00");
  assert.equal(until.value, "07:00");
  const results = join(parent, "Local results");
  await mkdir(results);
  await writeFile(join(results, "published.png"), Buffer.from([31, 21, 7]));
  const linked = await call("workspace_mutate", {
    request: { kind: "connectProject", path: results, org: "personal" },
  });
  const sparse = join(cache, "threshold");
  await writeFile(sparse, "");
  await truncate(sparse, 1_999_999_996);
  await ui.click("Workspace");
  await ui.find(
    () => ui.doc.body.textContent.includes("You can clean up 2 GB now"),
    "Today storage threshold",
  );
  await ui.click("Dismiss");
  await ui.click("Local results");
  await ui.click("Today");
  await ui.find(
    () => backend.calls.filter((c) => c.command === "storage_notice").length >= 2,
    "notice recheck",
  );
  assert.ok(!ui.doc.body.textContent.includes("You can clean up 2 GB now"));
  await ui.click("Local results");
  await ui.click("Project results");
  const thumbnail = await ui.find(
    () => ui.doc.querySelector('.project-results img[alt="published.png"]'),
    "project preview",
  );
  thumbnail.closest("button").click();
  await ui.find(
    () => ui.doc.querySelector('dialog[open] img[alt="published.png"]'),
    "project gallery",
  );
  await ui.click("Zoom in");
  await ui.click("Fit to window");
  await ui.click("Keep in panel");
  await ui.find(
    () => ui.doc.querySelector('aside[aria-label="Pinned material"] img[alt="published.png"]'),
    "project material in panel",
  );
  const move = await ui.find(
    () => ui.doc.querySelector('[aria-label="Trash published.png"]'),
    "trash action",
  );
  move.click();
  await ui.button("Confirm move to Trash");
  await ui.click("Cancel");
  assert.equal((await readFile(join(results, "published.png"))).length, 3);
  const source = (await call("output_list", { project: linked.id }))[0];
  const ticket = await call("output_review", { project: linked.id, item: source });
  await writeFile(join(results, "published.png"), "modified");
  await assert.rejects(call("output_trash", { ticket }), /changed/iu);
});

test("selected attachments survive relaunch, can be removed from the next turn, and send only once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-compose-"));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const binary = buildFixtureBinary("maintenance-fixture");
  let backend = host(binary, root);
  let ui;
  t.after(async () => {
    try {
      ui?.close();
    } finally {
      await backend.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  const call = (key, args) => backend.invoke(key, args);
  await call("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const bot = await call("workspace_mutate", {
    request: { kind: "newBot", org: "personal", name: "Draft bot" },
  });
  const { id } = await call("workspace_mutate", {
    request: { kind: "newThread", space: bot.id, title: "File handoff" },
  });
  const code = await buildDesktop();
  async function open() {
    ui = mountDesktop(code, { invoke: call });
    await ui.click("Workspace");
    await ui.click("Draft bot");
    await ui.click("File handoff");
  }
  await open();
  const w = ui.doc.defaultView;
  const files = ["first.txt", "second.txt"].map(
    (name) => new w.File([`fixture ${name}`], name, { type: "text/plain" }),
  );
  const input = await ui.find(() => ui.doc.querySelector('input[type="file"]'), "file picker");
  Object.defineProperty(input, "files", { value: files });
  input.dispatchEvent(new w.Event("change", { bubbles: true }));
  await ui.button("Remove from next message · first.txt");
  ui.close();
  await backend.close();
  backend = host(binary, root);
  await open();
  await ui.click("Remove from next message · second.txt");
  await ui.find(
    () => !ui.doc.body.textContent.includes("Remove from next message · second.txt"),
    "removed second draft",
  );
  await ui.click("Send");
  await ui.find(
    () => ui.doc.body.textContent.includes("Fixture received first.txt"),
    "first file delivered without typed text",
  );
  assert.deepEqual(await call("media_selection", { thread: id }), []);
  assert.equal((await call("media_list", { thread: id })).length, 2);
  await ui.field("Message", "Second turn");
  await ui.click("Send");
  await ui.find(
    () => ui.doc.body.textContent.includes("Fixture received no attachments"),
    "next turn has no repeated file",
  );
  await ui.click("Attach to next message · second.txt");
  await ui.button("Remove from next message · second.txt");
  await ui.field("Message", "Now use the second");
  await ui.click("Send");
  await ui.find(
    () => ui.doc.body.textContent.includes("Fixture received second.txt"),
    "reuse existing file only after choosing it",
  );
});
