import assert from "node:assert/strict";
import test from "node:test";
import { serviceBundle } from "../../desktop-ui/src/features/artifacts/author.ts";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { directory } from "./browser-helpers.mjs";
import { ledger } from "./conversation-helpers.mjs";

const shared = "Shared Slack";

const connectorCalls = (app) => ledger(app, "fixture-connector-calls.jsonl");

async function open(view, h, label) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  await view.find(() => view.doc.querySelector('[role="option"]'), `${label} options`);
  return trigger;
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
      organizations: directory("company-a"),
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
    value: directory("company-a", {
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
    }),
  });
  const view = await app.restart();
  return { app, view, h: ui(view), bundle, installed, account };
}

test("an account owned by Personal and scoped to Personal and Company A is chosen and used in Company A, while Company B can neither choose it nor run with it", async (t) => {
  const { app, view, h, bundle, installed, account } = await scopedApp(t);
  const read = bundle.manifest.actions.find((a) => a.operation === "read").id;
  await view.click("알림함");
  await view.click("수집 설정");
  await h.choose("커넥터", bundle.manifest.name);
  assert.ok((await optionsOf(view, h, "계정")).includes(shared));
  await h.choose("계정", shared);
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
  const used = await view.find(async () => {
    const made = await connectorCalls(app);
    return made.length ? made : null;
  }, "Company A collection");
  assert.ok(used.every((c) => c.account === account && c.url.startsWith("https://slack.com/")));
  const before = (await connectorCalls(app)).length;

  await h.choose("조직 태그", "Company B");
  await view.click("수집 설정");
  await h.choose("커넥터", bundle.manifest.name);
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
