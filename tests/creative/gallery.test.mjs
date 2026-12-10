import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";
test("optional studio opens attachment slides, audio and video and pins the next item in displayed order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "creative-studio-"));
  const own = cleanupProfile(t, dir);
  await writeFile(join(dir, "fixture-marker"), "synthetic");
  const backend = own(host(buildFixtureBinary("maintenance-fixture"), dir));
  const invoke = backend.invoke;
  const space = await invoke("workspace_mutate", {
    request: { kind: "newBot", name: "Studio bot", org: "personal" },
  });
  const thread = (
    await invoke("workspace_mutate", {
      request: { kind: "newThread", space: space.id, title: "Card news" },
    })
  ).id;
  const ui = mountDesktop(await buildDesktop(), backend);
  t.after(ui.close);
  await ui.button("Codex");
  assert.ok(
    ![...ui.doc.querySelectorAll("button")].some((b) => b.textContent === "Creative studio"),
  );
  const load = async (p) => JSON.parse(await readFile(p, "utf8"));
  const path = "addons/creative-studio/";
  await invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:creative",
      context: null,
      bundle: {
        manifest: await load(`${path}artifact.json`),
        files: { "panels/materials.json": await load(`${path}panels/materials.json`) },
      },
    },
  });
  for (const [name, file] of [
    ["clip.mp4", "clip.mp4"],
    ["audio.wav", "audio.wav"],
    ["slide-2.png", "slide.png"],
    ["slide-1.png", "slide.png"],
  ]) {
    const content = await readFile(`tests/creative/fixtures/${file}`);
    const id = await invoke("media_begin", { thread, name });
    await invoke("media_append", { id, offset: 0, bytes: [...content] });
    await invoke("media_finish", { id, size: content.length });
  }
  const w = ui.doc.defaultView;
  const urls = new Map();
  let n = 0;
  w.URL.createObjectURL = (blob) => {
    const key = `blob:studio/${++n}`;
    urls.set(key, blob);
    return key;
  };
  w.URL.revokeObjectURL = (key) => urls.delete(key);
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.dispatchEvent(new w.Event("t2e:addons"));
  await ui.click("Creative studio");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "org",
  );
  await ui.field("Studio organization", "personal");
  (
    await ui.find(
      () => ui.doc.querySelector('.result-thumbnail img[alt="slide-1.png"]'),
      "workbench material preview",
    )
  )
    .closest("button")
    .click();
  const img = await ui.find(() => ui.doc.querySelector('dialog img[alt="slide-1.png"]'), "slide");
  assert.deepEqual(
    Buffer.from(await urls.get(img.src).arrayBuffer()),
    await readFile("tests/creative/fixtures/slide.png"),
  );
  for (let i = 0; i < 28; i++) await ui.click("Zoom in");
  await ui.find(() => img.style.width === "800%", "maximum zoom");
  await ui.click("Fit to window");
  await ui.find(() => img.style.width === "100%", "fit");
  await ui.click("Next");
  await ui.find(() => ui.doc.querySelector('dialog img[alt="slide-2.png"]'), "next slide");
  await ui.click("Keep in panel");
  await ui.find(() => ui.doc.querySelector('aside img[alt="slide-2.png"]'), "pinned slide");
  for (const [file, kind] of [
    ["audio.wav", "audio"],
    ["clip.mp4", "video"],
  ]) {
    await ui.click(file);
    const player = await ui.find(
      () => ui.doc.querySelector(`dialog ${kind}[controls]`),
      `${kind} player`,
    );
    assert.deepEqual(
      Buffer.from(await urls.get(player.src).arrayBuffer()),
      await readFile(`tests/creative/fixtures/${file}`),
    );
    await ui.click("Close");
  }
});
