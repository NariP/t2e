import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { openConversation, seedConversation, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { ask, draftSaved, refreshed, settledRender } from "./conversation-helpers.mjs";

const organizations = {
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "atelier", name: "Atelier", color: "#5b6ea8" },
  ],
  current: "all",
  accounts: [],
  defaults: [],
};

const checkbox = (root, name) =>
  [...root.querySelectorAll("label.ui-checkbox")].find((el) => el.textContent.trim() === name);

test("hiding chosen organizations from Settings > General removes their projects and conversations everywhere without a visible indicator, work keeps landing while hidden, and Cmd+Shift+H brings them back", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await seedConversation(app, {
    title: "Garden plan",
    text: "Water the herbs",
    answer: "Noted",
    org: "personal",
    path: join(app.root, "garden"),
  });
  const studio = await seedConversation(app, {
    title: "Studio launch",
    text: "Draft the poster",
    answer: "Draft ready",
    org: "atelier",
    path: join(app.root, "studio"),
  });
  const view = await app.restart();
  const h = ui(view);
  const w = view.doc.defaultView;
  const settings = await h.openSettingsTab("일반");
  const names = [...settings.querySelectorAll(".hide-settings label.ui-checkbox")].map((el) =>
    el.textContent.trim(),
  );
  assert.deepEqual(names, ["Personal", "Atelier"]);
  view.doc.addEventListener("click", (event) => {
    if (event.target.matches?.('label.ui-checkbox > button[role="checkbox"]'))
      event.preventDefault();
  });
  checkbox(settings, "Atelier").querySelector("button").click();
  await view.find(
    () => checkbox(settings, "Atelier")?.querySelector('button[data-state="checked"]'),
    "Atelier chosen",
  );
  await view.click("지금 가리기");
  await view.find(() => settings.textContent.includes("화면 표시"), "hide on");
  await view.click("프로젝트");
  await view.find(() => view.doc.body.textContent.includes("Garden plan"), "personal shown");
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  const shown = view.doc.body.textContent;
  for (const word of ["Studio launch", "studio", "Atelier"])
    assert.ok(!shown.includes(word), `hidden: ${word}`);
  for (const word of ["가리는 중", "가림", "숨김 중"])
    assert.ok(!shown.includes(word), `no indicator ${word}`);
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "localExchange", id: studio.id, text: "Pick a font", answer: "Serif it is" },
  });
  await refreshed(app, view);
  assert.ok(!view.doc.body.textContent.includes("Studio launch"));
  w.dispatchEvent(new w.KeyboardEvent("keydown", { key: "H", metaKey: true, shiftKey: true }));
  await view.find(() => view.doc.body.textContent.includes("Studio launch"), "atelier back");
  await openConversation(view, "Studio launch");
  await view.find(
    () => view.doc.body.textContent.includes("Serif it is"),
    "work landed while hidden",
  );
  w.dispatchEvent(new w.KeyboardEvent("keydown", { key: "h", metaKey: true, shiftKey: true }));
  await view.find(
    () => !view.doc.body.textContent.includes("Studio launch"),
    "hidden again by shortcut",
  );
});

test("a bot chosen in Settings > General disappears from the bots screen while hiding is on and the other bots stay", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  for (const name of ["Memo Keeper", "Errand Runner"])
    await app.backend.invoke("workspace_mutate", {
      request: { kind: "newBot", org: "personal", name },
    });
  const view = await app.restart();
  const h = ui(view);
  await view.click("봇");
  await view.find(
    () =>
      view.doc.body.textContent.includes("Memo Keeper") &&
      view.doc.body.textContent.includes("Errand Runner"),
    "both bots",
  );
  const settings = await h.openSettingsTab("일반");
  view.doc.addEventListener("click", (event) => {
    if (event.target.matches?.('label.ui-checkbox > button[role="checkbox"]'))
      event.preventDefault();
  });
  (await view.find(() => checkbox(settings, "Errand Runner"), "bot choice"))
    .querySelector("button")
    .click();
  await view.find(
    () => checkbox(settings, "Errand Runner")?.querySelector('button[data-state="checked"]'),
    "bot chosen",
  );
  await view.click("지금 가리기");
  await view.find(() => settings.textContent.includes("화면 표시"), "hide on");
  await view.click("봇");
  await view.find(() => view.doc.body.textContent.includes("Memo Keeper"), "other bot shown");
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  assert.ok(!view.doc.body.textContent.includes("Errand Runner"));
  const w = view.doc.defaultView;
  w.dispatchEvent(new w.KeyboardEvent("keydown", { key: "H", metaKey: true, shiftKey: true }));
  await view.find(() => view.doc.body.textContent.includes("Errand Runner"), "hidden bot restored");
});

test("toggling hide mode on and off preserves hidden organization tabs and unsent drafts", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await seedConversation(app, {
    title: "Garden plan",
    text: "Water the herbs",
    answer: "Noted",
    org: "personal",
    path: join(app.root, "garden"),
  });
  await seedConversation(app, {
    title: "Studio launch",
    text: "Draft the poster",
    answer: "Draft ready",
    org: "atelier",
    path: join(app.root, "studio"),
  });
  const view = await app.restart();
  const h = ui(view);
  const w = view.doc.defaultView;
  await view.click("프로젝트");
  await view.find(() => view.doc.body.textContent.includes("studio"), "studio visible");
  await view.click("studio");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)'),
    "studio composer",
  );
  h.type(composer, "Atelier unsent draft");
  await draftSaved(view, "Atelier unsent draft");

  const settings = await h.openSettingsTab("일반");
  view.doc.addEventListener("click", (event) => {
    if (event.target.matches?.('label.ui-checkbox > button[role="checkbox"]'))
      event.preventDefault();
  });
  checkbox(settings, "Atelier").querySelector("button").click();
  await view.find(
    () => checkbox(settings, "Atelier")?.querySelector('button[data-state="checked"]'),
    "Atelier chosen",
  );
  await view.click("지금 가리기");
  await view.find(() => settings.textContent.includes("화면 표시"), "hide on");

  await view.click("프로젝트");
  await view.find(() => view.doc.body.textContent.includes("Garden plan"), "personal shown");
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  for (const word of ["Atelier unsent draft", "Studio launch", "studio", "Atelier"]) {
    assert.ok(!view.doc.body.textContent.includes(word), `hidden while hide on: ${word}`);
  }

  w.dispatchEvent(new w.KeyboardEvent("keydown", { key: "H", metaKey: true, shiftKey: true }));
  await view.find(() => view.doc.body.textContent.includes("studio"), "studio restored");
  await view.find(
    () =>
      view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]')?.value ===
      "Atelier unsent draft",
    "unsent draft restored",
  );
});
