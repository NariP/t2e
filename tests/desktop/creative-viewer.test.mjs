import assert from "node:assert/strict";
import { mkdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { uiClock } from "../support/ui-clock.mjs";
import { installDirect, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};

async function creativeStudio() {
  const read = async (path) => JSON.parse(await readFile(join("addons/creative-studio", path)));
  return {
    manifest: await read("artifact.json"),
    files: { "panels/materials.json": await read("panels/materials.json") },
  };
}

async function workbenchList(t) {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await installDirect(app, await creativeStudio(), "local:/synthetic/creative-studio");
  await mkdir(join(app.root, "Gallery"));
  const folder = await realpath(join(app.root, "Gallery"));
  const names = ["evening.png", "noon.png", "morning.png"];
  for (const [i, name] of names.entries()) {
    await writeFile(join(folder, name), pixel);
    await utimes(join(folder, name), 1_700_000_000 + i, 1_700_000_000 + i);
  }
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: folder },
  });
  const view = await app.restart();
  view.doc.defaultView.HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
    this.dataset.modal = "true";
  };
  let blobs = 0;
  Object.assign(view.doc.defaultView.URL, {
    createObjectURL: () => `blob:https://fixture.invalid/${++blobs}`,
    revokeObjectURL: () => {},
  });
  const h = ui(view);
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/create");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("생성 현황"), "creative panel");
  const items = await view.find(() => {
    const body = h.activeBody();
    const rows = [...(body?.querySelectorAll("li > button") ?? [])].filter((b) =>
      /\.png$/.test(b.textContent.trim()),
    );
    return rows.length === 3 ? rows : null;
  }, "three creative items");
  return { app, view, h, items, shown: items.map((b) => b.textContent.trim()) };
}
const gallery = (view) => view.doc.querySelector("dialog.asset-gallery[open]");
const asked = (app, command) => app.backend.calls.some((c) => c.command === command);
async function answeredSoFar(app) {
  await app.backend.invoke("change_events_active");
  await new Promise((resolve) => setImmediate(resolve));
}
const zoomText = (view) =>
  [...gallery(view).querySelectorAll("footer span")].map((s) => s.textContent).join("");

test("an image preview from the workbench creative list opens as a full-window modal, zooms between 1x and 8x, and Fit returns to the default", async (t) => {
  const { view, h, items, shown } = await workbenchList(t);
  items[0].click();
  const dialog = await view.find(() => gallery(view), "gallery");
  assert.equal(dialog.dataset.modal, "true");
  assert.equal(dialog.getAttribute("aria-label"), shown[0]);
  await view.find(() => dialog.querySelector(`img[alt="${shown[0]}"]`), "image");
  const button = (name) => h.byText("button", name, dialog);
  assert.equal(zoomText(view), "100%");
  assert.equal(button("축소").disabled, true);
  assert.equal(button("화면에 맞춤").disabled, true);
  for (let i = 0; i < 40 && !button("확대").disabled; i++) {
    button("확대").click();
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.equal(zoomText(view), "800%");
  assert.equal(button("확대").disabled, true, "zoom stops at 8x");
  assert.equal(dialog.querySelector("img").style.width, "800%");
  button("축소").click();
  await view.find(() => zoomText(view) === "775%", "zoom out");
  button("화면에 맞춤").click();
  await view.find(() => zoomText(view) === "100%", "fit");
  assert.equal(dialog.querySelector("img").style.width, "100%");
});

test("Next in the enlarged view follows the on-screen order and Keep in panel closes it and shows that item in the work panel", async (t) => {
  const { view, h, items, shown } = await workbenchList(t);
  items[0].click();
  const dialog = await view.find(() => gallery(view), "gallery");
  assert.match(dialog.textContent, /1 \/ 3/);
  h.byText("button", "확대", dialog).click();
  h.byText("button", "다음", dialog).click();
  await view.find(() => gallery(view)?.getAttribute("aria-label") === shown[1], "next item");
  assert.match(gallery(view).textContent, /2 \/ 3/);
  assert.equal(zoomText(view), "100%");
  h.byText("button", "패널에 두기", gallery(view)).click();
  await view.find(() => !gallery(view), "gallery closed");
  const pinned = await view.find(
    () => h.activeBody()?.querySelector('aside[aria-label="패널 소재"]'),
    "pinned material",
  );
  assert.equal(pinned.querySelector("h3").textContent, shown[1]);
  await view.find(() => pinned.querySelector(`img[alt="${shown[1]}"]`), "pinned image");
  assert.equal(h.tabs().at(-1), "생성 현황");
});

test("an old studio link opens the generation panel on Today without an installed package, at launch and from another page", async (t) => {
  const arrivals = {
    "at launch": () =>
      openApp(t, { language: "ko", sections: { organizations }, path: "/#studio" }),
    "from another page": async () => {
      const app = await openApp(t, { language: "ko", sections: { organizations } });
      const { view } = app;
      view.doc.defaultView.location.hash = "skills";
      await view.find(() => view.doc.querySelector("main.page-skills"), "skills page");
      view.doc.defaultView.location.hash = "studio";
      return app;
    },
  };
  for (const [arrival, open] of Object.entries(arrivals)) {
    const app = await open();
    const { view } = app;
    await view.find(
      () => view.doc.querySelector("main.page-home") && view.doc.querySelector(".generation-panel"),
      `legacy link ${arrival}`,
    );
    assert.equal(view.doc.defaultView.location.hash, "#today", arrival);
    assert.ok(ui(view).tabs().includes("생성 현황"), arrival);
    await view.find(
      () => asked(app, "creative_index") && asked(app, "creative_action"),
      `results and progress read by the panel ${arrival}`,
    );
    await answeredSoFar(app);
    assert.ok(view.doc.querySelector(".generation-panel"), arrival);
  }
});

test("the active bot can ask for progress and sees only its own jobs first", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations },
    commands: {
      creative_action: ({ request }) => {
        const thread = request.thread || "other";
        return [
          {
            id: "one",
            thread,
            organization: "personal",
            state: "failed",
            prompt: "Synthetic picture",
            engine: "Engine",
            model: "Model",
            title: "Current",
            created: 1,
          },
        ];
      },
    },
  });
  const { view } = app;
  view.doc.defaultView.HTMLCanvasElement.prototype.getContext = () => null;
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "newBot", org: "personal", name: "Synthetic Helper" },
  });
  await view.click("봇");
  await view.click("Synthetic Helper");
  const box = await view.find(() => view.doc.querySelector(".bot-chat-pane textarea"), "bot");
  const failed = await view.find(
    () => view.doc.querySelector('button[aria-label="제작, 실패 1"]'),
    "unacknowledged failure",
  );
  assert.equal(failed.querySelector(".count-badge").dataset.tone, "warning");
  const h = ui(view);
  h.type(box, "지금 만드는 거 보여 줘");
  h.key(box, "Enter");
  const panel = await view.find(() => view.doc.querySelector(".generation-panel"), "bot panel");
  await view.find(() => panel.querySelector(".count-badge"), "other jobs");
  assert.equal(panel.querySelector('button[aria-pressed="true"]').textContent, "이 대화");
  assert.ok(!panel.textContent.includes("Synthetic picture"));
});

test("the composer menu opens progress and a collapsed panel stops loading the gallery", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const { view } = app;
  await view.click("오늘");
  await view.click("추가 메뉴");
  const menu = await view.find(() => view.doc.querySelector(".composer-tools-popover"), "menu");
  const entry = ui(view).byText("button", "생성 현황", menu);
  assert.ok(entry);
  entry.click();
  const reads = () => app.backend.calls.filter((c) => c.command === "creative_index").length;
  await view.find(() => reads() > 0, "visible gallery");
  await view.click("패널 접기");
  await view.find(() => !view.doc.querySelector(".generation-panel"), "closed panel");
  const clock = uiClock({ minimum: 1 });
  clock.attach(view.doc.defaultView);
  const before = reads();
  view.emit("t2e:jobs");
  await answeredSoFar(app);
  await clock.advance(1000);
  assert.equal(reads(), before);
});
