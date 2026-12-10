import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { serviceBundle } from "../../desktop-ui/src/features/artifacts/author.ts";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const orgs = [
  { id: "personal", name: "Personal", color: "#487b69" },
  { id: "company-a", name: "Company A", color: "#5971a7" },
  { id: "company-b", name: "Company B", color: "#ad714c" },
];
const shared = "Shared Slack";

async function connectorCalls(app) {
  const text = await readFile(join(app.root, "fixture-connector-calls.jsonl"), "utf8").catch(
    () => "",
  );
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function open(view, h, label) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  await view.find(() => view.doc.querySelector('[role="option"]'), `${label} options`);
  return trigger;
}

async function choose(view, h, label, option) {
  const trigger = await open(view, h, label);
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
}

async function optionsOf(view, h, label) {
  await open(view, h, label);
  const names = [...view.doc.querySelectorAll('[role="option"]')].map((el) =>
    el.textContent.trim(),
  );
  h.key(view.doc.querySelector('[role="listbox"]') ?? view.doc.activeElement, "Escape");
  await view.find(() => !view.doc.querySelector('[role="option"]'), `${label} closed`);
  return names;
}

async function scopedApp(t) {
  const app = await openApp(t, {
    language: "ko",
    sections: {
      organizations: {
        current: "company-a",
        organizations: orgs,
        accounts: [],
        connectorBindings: [],
        defaults: [],
      },
    },
  });
  const bundle = serviceBundle("slack");
  const installed = {};
  for (const org of ["company-a", "company-b"])
    installed[org] = await app.backend.invoke("artifact_library", {
      request: {
        op: "create",
        requestId: crypto.randomUUID(),
        context: { organization: org },
        bundle,
      },
    });
  const account = crypto.randomUUID();
  const origin = new URL(bundle.manifest.baseUrl).origin;
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "company-a",
      organizations: orgs,
      accounts: [
        {
          id: account,
          owner: "personal",
          label: shared,
          scope: ["personal", "company-a"],
          service: "slack",
        },
      ],
      connectorBindings: ["company-a", "company-b"].map((organization) => ({
        connectorId: installed[organization].id,
        organization,
        origin,
        service: "slack",
      })),
      defaults: [],
    },
  });
  const view = await app.restart();
  return { app, view, h: ui(view), bundle, installed, account };
}

test("an account owned by Personal and scoped to Personal and Company A is chosen and used in Company A, while Company B can neither choose it nor run with it", async (t) => {
  const { app, view, h, bundle, installed, account } = await scopedApp(t);
  const read = bundle.manifest.actions.find((a) => a.operation === "read").id;
  await view.click("알림함");
  await view.click("수집 설정");
  await choose(view, h, "커넥터", bundle.manifest.name);
  assert.ok((await optionsOf(view, h, "계정")).includes(shared));
  await choose(view, h, "계정", shared);
  await view.field("채널·페이지·파일 ID", "C123");
  await view.click("소스 등록");
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
        a.textContent.includes(bundle.manifest.name),
      ),
    "Company A source",
  );
  const [source] = await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: "company-a" },
  });
  await view.click("수집 설정");
  await view.click("지금 수집");
  let used = [];
  for (let i = 0; i < 400 && !used.length; i++) {
    used = await connectorCalls(app);
    if (!used.length) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(used.length, "Company A collection");
  assert.ok(used.every((c) => c.account === account && c.url.startsWith("https://slack.com/")));
  const before = (await connectorCalls(app)).length;

  await choose(view, h, "조직 태그", "Company B");
  await view.click("수집 설정");
  await choose(view, h, "커넥터", bundle.manifest.name);
  assert.ok(!(await optionsOf(view, h, "계정")).includes(shared));
  await view.field("채널·페이지·파일 ID", "C456");
  await view.click("소스 등록");
  await view.find(
    () =>
      [...view.doc.querySelectorAll('.inbox-settings [role="alert"]')].some((el) =>
        el.textContent.includes("이 소스에 연결된 계정을 선택해 주세요."),
      ),
    "Company B refuses the source without an allowed account",
  );
  assert.deepEqual(
    await app.backend.invoke("inbox_action", {
      request: { kind: "sources", organization: "company-b" },
    }),
    [],
  );
  await assert.rejects(
    app.backend.invoke("inbox_action", {
      request: {
        kind: "saveSource",
        organization: "company-b",
        name: "Company B source",
        service: "slack",
        connector: installed["company-b"].id,
        revision: installed["company-b"].revision,
        readAction: read,
        replyAction: null,
        account,
        target: "C456",
        place: "",
      },
    }),
    /unavailable or its scope has changed/,
  );
  await assert.rejects(
    app.backend.invoke("run_artifact_action", {
      call: {
        id: installed["company-b"].id,
        revision: installed["company-b"].revision,
        action: read,
        body: {},
        context: { organization: "company-b" },
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
        account,
      },
    }),
  );
  await assert.rejects(
    app.backend.invoke("inbox_sync", { organization: "company-b", id: source.id }),
    /unavailable in this organization/,
  );
  await assert.rejects(
    app.backend.invoke("run_artifact_action", {
      call: {
        id: installed["company-a"].id,
        revision: installed["company-a"].revision,
        action: read,
        body: {},
        context: { organization: "company-b" },
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
        account,
      },
    }),
  );
  assert.equal((await connectorCalls(app)).length, before);
});
