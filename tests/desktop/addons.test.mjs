import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
  installDirect,
  installFromFolder,
  sampleAddon,
  ui,
  writePackage,
} from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { settledRender } from "./conversation-helpers.mjs";

const frameIn = (body) => body?.querySelector("iframe.addon-frame");

test("an add-on installed once shows its header button and menu item, and each opens only its own tab once", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const view = app.view;
  const h = ui(view);
  const pkg = sampleAddon();
  await writePackage(join(app.root, "fixture-package"), pkg.manifest, pkg.files);
  const details = await installFromFolder(app, view, h);
  assert.match(details.출처, /^로컬 폴더 · /);
  assert.equal(details.헤더, "Board (버튼), Notes (메뉴)");
  const board = await view.button("Board");
  assert.ok(board.closest("header.topbar"), "button placement sits in the app header");
  assert.equal(h.tabs().length, 0);
  board.click();
  await view.find(() => h.tabs().includes("Sample board"), "board tab");
  assert.deepEqual(h.tabs(), ["Sample board"]);
  const boardBody = h.activeBody();
  assert.equal(boardBody.getAttribute("aria-label"), "Sample board");
  const frame = frameIn(boardBody);
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.match(frame.getAttribute("srcdoc"), /<li>First card<\/li><li>Second card<\/li>/);
  await h.headerMenu("Notes");
  await view.find(() => h.tabs().includes("Sample notes"), "notes tab");
  assert.deepEqual(h.tabs(), ["Sample board", "Sample notes"]);
  assert.equal(h.activeBody().getAttribute("aria-label"), "Sample notes");
  assert.match(frameIn(h.activeBody()).getAttribute("srcdoc"), /<td>Remember the sample<\/td>/);
  (await view.button("Board")).click();
  await view.find(
    () => h.activeBody()?.getAttribute("aria-label") === "Sample board",
    "board selected",
  );
  assert.deepEqual(h.tabs(), ["Sample board", "Sample notes"], "no duplicate tab");
  const installs = app.backend.calls.filter(
    (c) => c.command === "artifact_library" && c.args.request.op === "install",
  );
  assert.equal(installs.length, 1);
  assert.equal(installs[0].args.request.context, null, "installation picks no organization");
});

test("an add-on tab sits beside built-in tabs and stays visible while the user types, and the user can switch between them", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const view = app.view;
  const h = ui(view);
  const pkg = sampleAddon();
  await writePackage(join(app.root, "fixture-package"), pkg.manifest, pkg.files);
  await installFromFolder(app, view, h);
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  await view.click("추가 메뉴");
  await view.click("상호 리뷰");
  await view.click("추가 메뉴");
  await view.click("Sample board");
  await view.find(() => h.tabs().includes("Sample board"), "add-on tab");
  assert.deepEqual(h.tabs(), ["상호 리뷰", "Sample board"]);
  h.type(composer, "Draft while the board stays open");
  await settledRender(view);
  assert.equal(composer.value, "Draft while the board stays open");
  assert.equal(h.activeBody().getAttribute("aria-label"), "Sample board");
  assert.ok(frameIn(h.activeBody()));
  h.byText('[role="tab"]', "상호 리뷰", h.panel()).click();
  await view.find(() => h.activeBody()?.getAttribute("aria-label") === "상호 리뷰", "built-in");
  h.byText('[role="tab"]', "Sample board", h.panel()).click();
  await view.find(() => frameIn(h.activeBody()), "add-on tab again");
  assert.equal(composer.value, "Draft while the board stays open");
});

test("a retired Mac controls installation survives restart without a dead panel", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const old = {
    manifest: {
      schemaVersion: 1,
      packageId: "65a68d91-4297-429a-b937-17eae5ab293f",
      name: "Mac app controls",
      version: "1.0.0",
      kind: "addon",
      panels: [{ id: "native-controls", title: "Mac app controls", entry: "panels/native.json" }],
      headers: [],
      scripts: [],
    },
    files: {
      "panels/native.json": {
        type: "list",
        items: ["Inspect the selected Mac app and review a control before pressing it."],
      },
    },
  };
  await installDirect(app, old, "local:/synthetic/legacy");
  const current = sampleAddon();
  await installDirect(app, current);
  const view = await app.restart();
  const manager = await ui(view).openSettingsTab("애드온");
  await view.find(() => manager.textContent.includes(current.manifest.name), "installed list");
  assert.equal(manager.textContent.includes(old.manifest.name), false);
  const items = await app.backend.invoke("artifact_library", {
    request: { op: "list", context: null },
  });
  assert.ok(items.some((item) => item.bundle.manifest.packageId === old.manifest.packageId));
  assert.equal(
    app.backend.calls.some((call) => call.command === "native_control"),
    false,
  );
});
