import assert from "node:assert/strict";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { ask, settledRender } from "./conversation-helpers.mjs";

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
  h.type(composer, "/key");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("키 등록"), "key panel tab");
  await view.find(
    () => tagValue(view, "키 계정 태그") === "Personal",
    "panel defaults to first organization",
  );
  const panelOrganizations = () =>
    Array.from(h.activeBody()?.querySelectorAll(".vault-org-badge") ?? [], (badge) =>
      badge.textContent.trim(),
    );
  await view.find(() => panelOrganizations().includes("Personal"), "Personal badge in key panel");
  assert.deepEqual(panelOrganizations(), ["Personal"]);
  await choose(view, h, "키 계정 태그", "Atelier");
  await view.find(() => panelOrganizations().includes("Atelier"), "Atelier badge in key panel");
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  assert.equal(tagValue(view, "키 계정 태그"), "Atelier");
  assert.deepEqual(panelOrganizations(), ["Atelier"]);
});

test("API service usage card shows all visible organizations with badges, multi-select popover filter, and collapsible manual form", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations },
    commands: { connector_catalog: () => [] },
  });
  await app.backend.invoke("usage_balances", {
    organization: "personal",
    action: { kind: "record", service: "OpenAI", value: "15.0", unit: "USD" },
  });
  await app.backend.invoke("usage_balances", {
    organization: "atelier",
    action: { kind: "record", service: "Anthropic", value: "28.5", unit: "USD" },
  });
  const view = await app.restart();
  const h = ui(view);
  await view.click("사용량");
  const card = await view.find(
    () => view.doc.querySelector(".provider-balances"),
    "usage balances card",
  );
  await view.find(() => card.textContent.includes("API 서비스 사용량"), "card title");
  assert.ok(!view.doc.querySelector('[role="combobox"][aria-label="잔액을 확인할 조직"]'));
  await view.find(
    () => card.textContent.includes("OpenAI") && card.textContent.includes("Anthropic"),
    "all visible org balances loaded",
  );
  const rows = () => [...card.querySelectorAll("li")];
  assert.equal(rows().length, 2);
  assert.ok(rows()[0].querySelector('[data-slot="badge"]')?.textContent.includes("Personal"));
  assert.ok(rows()[1].querySelector('[data-slot="badge"]')?.textContent.includes("Atelier"));

  assert.ok(!card.querySelector("form"));
  await view.click("직접 추가하기");
  await view.find(() => card.querySelector("form"), "manual form expanded");
  await choose(view, h, "조직", "Atelier");
  const typeField = (label, value) => {
    const input = [...card.querySelectorAll("label")]
      .find((el) => el.firstChild?.textContent.trim() === label)
      ?.querySelector("input");
    assert.ok(input, `${label} input`);
    h.type(input, value);
  };
  typeField("서비스", "Runway");
  typeField("금액", "40");
  typeField("단위", "USD");
  await view.click("잔액 저장");
  await view.find(
    () =>
      rows().some((li) => li.textContent.includes("Runway") && li.textContent.includes("Atelier")),
    "saved balance for selected org",
  );
  assert.ok(!card.querySelector("form"), "form collapses after save");

  await view.click("조직 필터");
  const popover = await view.find(
    () => view.doc.querySelector('[data-slot="popover-content"]'),
    "org filter popover",
  );
  const toggleOrg = async (name) => {
    const box = [...popover.querySelectorAll("label.ui-checkbox")]
      .find((el) => el.textContent.trim() === name)
      ?.querySelector('button[role="checkbox"]');
    assert.ok(box, `${name} checkbox`);
    const before = box.getAttribute("aria-checked");
    box.click();
    await view.find(() => box.getAttribute("aria-checked") !== before, `${name} toggled`);
  };
  await toggleOrg("Atelier");
  await view.find(
    () =>
      card.textContent.includes("Anthropic") &&
      card.textContent.includes("Runway") &&
      !card.textContent.includes("OpenAI"),
    "filtered to Atelier",
  );
  await toggleOrg("Personal");
  await view.find(
    () => card.textContent.includes("OpenAI") && card.textContent.includes("Anthropic"),
    "both orgs selected",
  );
  await toggleOrg("Atelier");
  await toggleOrg("Personal");
  await view.find(() => rows().length === 3, "clearing filter shows all visible organizations");
});
