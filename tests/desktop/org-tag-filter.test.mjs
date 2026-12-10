import assert from "node:assert/strict";
import test from "node:test";
import { pause, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const orgs = [
  { id: "personal", name: "Personal", color: "#487b69" },
  { id: "atelier", name: "Atelier", color: "#5b6ea8" },
];
const account = (id, owner, label, service) => ({
  id,
  owner,
  label,
  scope: [owner],
  service,
  kind: "api-key",
  secretRef: `secret-${id}`,
});
const organizations = {
  current: null,
  organizations: orgs,
  accounts: [
    account("8d1f5c6e-1a2b-4c3d-8e9f-0a1b2c3d4e51", "personal", "Home writer", "gemini"),
    account("8d1f5c6e-1a2b-4c3d-8e9f-0a1b2c3d4e52", "atelier", "Studio writer", "gemini"),
  ],
  defaults: [],
};

async function choose(view, h, label, option) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
  return trigger;
}
const tagValue = (view, label) =>
  view.doc.querySelector(`[role="combobox"][aria-label="${label}"]`)?.textContent.trim();

test("each screen keeps its own organization filter and a work panel opened from All picks its account tag separately", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations },
    commands: { connector_catalog: () => [] },
  });
  const view = app.view;
  const h = ui(view);
  view.doc.defaultView.location.hash = "vault";
  h.mouse(await view.find(() => h.byText('[role="tab"]', "API 키·비밀번호"), "secrets tab"));
  await view.find(
    () =>
      view.doc.body.textContent.includes("Home writer") &&
      view.doc.body.textContent.includes("Studio writer"),
    "both accounts in All",
  );
  assert.equal(tagValue(view, "조직 태그"), "전체");
  await choose(view, h, "조직 태그", "Atelier");
  const onlyStudio = () =>
    view.doc.body.textContent.includes("Studio writer") &&
    !view.doc.body.textContent.includes("Home writer");
  await view.find(onlyStudio, "personal account filtered out");
  await view.click("알림함");
  await view.find(() => tagValue(view, "조직 태그") === "전체", "inbox keeps its own filter");
  view.doc.defaultView.location.hash = "vault";
  await view.find(() => tagValue(view, "조직 태그") === "Atelier", "vault filter kept");
  await view.find(onlyStudio, "vault still filtered");

  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/polish");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("윤문"), "polish tab");
  const panelAccount = () =>
    h.activeBody()?.querySelector('[role="combobox"][aria-label="윤문에 사용할 계정"]')
      ?.textContent;
  await view.find(
    () => tagValue(view, "계정 태그") === "Personal",
    "panel defaults to first organization",
  );
  await view.find(() => panelAccount()?.includes("Home writer"), "personal writer in panel");
  await choose(view, h, "계정 태그", "Atelier");
  await view.find(() => panelAccount()?.includes("Studio writer"), "atelier writer in panel");
  await pause(50);
  assert.ok(!panelAccount().includes("Home writer"));
});
