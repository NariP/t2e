import assert from "node:assert/strict";
import test from "node:test";
import { panelCatalog, panelTitle } from "../../desktop-ui/src/lib/panel-catalog.ts";
import { textFor } from "../../desktop-ui/src/lib/translation.ts";
import { conversationApp, dom, problems, until } from "./conversation-helpers.mjs";

const ids = Object.keys(panelCatalog);
const title = (id) => panelTitle(textFor("ko"), id);
const unavailableInFixture = new Set([
  "usage_refresh_quota",
  "simulator_control",
  "creative_index",
  "code_view",
]);

test("every registered work panel opens as a tab with its registered name, renders without a render failure, and account-tag panels show the chooser in the All scope", async (t) => {
  const app = await conversationApp(
    t,
    {},
    {
      path: "/#usage",
      storage: {
        "t2e.panels": JSON.stringify({ "all:usage": { tabs: ids, active: null, width: 440 } }),
      },
    },
  );
  const view = app.view;
  view.doc.defaultView.URL.revokeObjectURL ??= () => {};
  const ui = dom(view);
  const panel = () => view.doc.getElementById("workbench-panel");
  const tabs = () => (panel() ? ui.all('.workbench-tabs [role="tab"]', panel()) : []);
  const body = () =>
    (panel() ? ui.all(':scope > [role="tabpanel"]', panel()) : []).find((el) => !el.hidden);

  await until(() => tabs().length === ids.length, "every registered panel tab");
  assert.deepEqual(
    tabs().map((el) => el.textContent.trim()),
    ids.map(title),
  );

  for (const id of ids) {
    const { accountTag } = panelCatalog[id];
    const tab = tabs()[ids.indexOf(id)];
    tab.click();
    const shown = await until(
      () => body()?.getAttribute("aria-label") === title(id) && body()?.childElementCount && body(),
      `${id} panel body`,
    );
    await until(() => shown.textContent.trim() || shown.querySelector("*"), `${id} content`);
    assert.ok(!shown.querySelector(".error-screen"), `${id} rendered without failure`);
    assert.equal(tabs().length, ids.length, `${id} kept the workbench mounted`);
    const chooser = () => shown.querySelector('.account-tool-toolbar [aria-label="계정 태그"]');
    if (accountTag === "toolbar") await until(chooser, `${id} account tag chooser`);
    else assert.ok(!chooser(), `${id} has no account tag toolbar`);
  }
  assert.deepEqual(
    problems(app).filter(([command]) => !unavailableInFixture.has(command)),
    [],
  );
});

test("a saved layout whose open panel no longer exists opens with the other saved tabs and no error", async (t) => {
  const saved = {
    tabs: ["polish", "weather", "memory"],
    active: "polish",
    lastActive: "polish",
    orgs: { polish: "personal" },
    width: 440,
  };
  const app = await conversationApp(
    t,
    {},
    { path: "/#usage", storage: { "t2e.panels": JSON.stringify({ "all:usage": saved }) } },
  );
  const view = app.view;
  const ui = dom(view);
  const panel = () => view.doc.getElementById("workbench-panel");
  const tabs = () =>
    (panel() ? ui.all('.workbench-tabs [role="tab"]', panel()) : []).map((el) =>
      el.textContent.trim(),
    );
  await until(() => tabs().length > 0, "the saved tabs");
  assert.deepEqual(tabs(), [title("weather"), title("memory")]);
  assert.ok(!view.doc.querySelector(".error-screen"));
  assert.deepEqual(problems(app), []);
});
