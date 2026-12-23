import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  installFromFolder,
  openConversation,
  sampleAddon,
  seedConversation,
  ui,
  writePackage,
} from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { ask, settledRender } from "./conversation-helpers.mjs";

const connectorBundle = (requiresAuth) => ({
  manifest: {
    schemaVersion: 1,
    packageId: "6c1b9f24-8d3e-4f7a-b2c5-91e0d4a7f3b8",
    name: "Sample records",
    version: "1.0.0",
    kind: "connector",
    baseUrl: "https://records.example.invalid",
    ...(requiresAuth ? { requiresAuth: true } : {}),
    actions: [{ id: "list", title: "List records", operation: "read", path: "/records" }],
  },
  files: {},
});

async function createConnector(app, organization, requiresAuth) {
  return app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      bundle: connectorBundle(requiresAuth),
      context: { organization },
    },
  });
}

function addonWithScript(connector) {
  return sampleAddon({
    manifest: { scripts: ["scripts/sync.json"] },
    files: {
      "scripts/sync.json": {
        type: "steps",
        steps: ["Sync records"],
        calls: [{ connector: connector.id, revision: connector.revision, action: "list" }],
      },
    },
  });
}

async function connectorCalls(root) {
  const text = await readFile(join(root, "fixture-connector-calls.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("a job started in an add-on tab keeps running after the tab closes and the reopened tab shows its single finished run", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const view = app.view;
  const h = ui(view);
  const connector = await createConnector(app, "personal", false);
  const pkg = addonWithScript(connector);
  await writePackage(join(app.root, "fixture-package"), pkg.manifest, pkg.files);
  const details = await installFromFolder(app, view, h);
  assert.match(details.동작, /Sync records · 커넥터 동작 list/);
  await view.click("오늘");
  await view.click("Board");
  await view.find(() => h.activeBody()?.getAttribute("aria-label") === "Sample board", "tab");
  await view.click("Sync records 실행");
  await view.click("Sample board 닫기");
  assert.deepEqual(h.tabs(), []);
  assert.equal(
    app.backend.calls.filter((c) => c.command === "artifact_script" && c.args.request.op === "run")
      .length,
    0,
    "the run had not finished when the tab closed",
  );
  await view.find(
    () =>
      app.backend.calls.some((c) => c.command === "artifact_script" && c.args.request.op === "run"),
    "run continues without the tab",
  );
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  assert.equal(
    (await connectorCalls(app.root)).length,
    1,
    "the run reached the connector while the tab was closed",
  );
  await view.click("Board");
  const output = await view.find(
    () =>
      [...(h.activeBody()?.querySelectorAll(".addon-script output") ?? [])].find((el) =>
        el.textContent.startsWith("완료"),
      ),
    "finished state",
  );
  assert.match(output.textContent, /완료 \(1\/1\)/);
  assert.match(output.textContent, /Fixture response/);
  assert.equal((await readdir(join(app.root, "script-runs"))).length, 1);
  assert.equal((await connectorCalls(app.root)).length, 1);
});

test("one installed add-on opens in a company marketing project and in Personal; its connector call uses the company account and stops before any call in Personal", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: {
      organizations: {
        organizations: [
          { id: "personal", name: "Personal", color: "#487b69" },
          { id: "company", name: "Company", color: "#5971a7" },
        ],
        current: null,
        accounts: [
          {
            id: "acct-company",
            label: "Company records",
            owner: "company",
            scope: ["company"],
            service: "sample-records",
          },
        ],
        defaults: [],
        connectorBindings: [],
      },
    },
  });
  const connector = await createConnector(app, "company", true);
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  directory.connectorBindings = [
    {
      connectorId: connector.id,
      organization: "company",
      origin: "https://records.example.invalid",
      service: "sample-records",
      keyId: "acct-company",
    },
  ];
  await app.backend.invoke("write_profile_section", { section: "organizations", value: directory });
  const pkg = addonWithScript(connector);
  await writePackage(join(app.root, "fixture-package"), pkg.manifest, pkg.files);
  await seedConversation(app, {
    org: "company",
    path: join(app.root, "Marketing"),
    title: "Campaign check",
    text: "Check",
    answer: "Ready",
  });
  await seedConversation(app, {
    org: "personal",
    path: join(app.root, "Home"),
    title: "Home check",
    text: "Check",
    answer: "Ready",
  });
  const view = await app.restart();
  const h = ui(view);
  await installFromFolder(app, view, h);
  const install = app.backend.calls.find(
    (c) => c.command === "artifact_library" && c.args.request.op === "install",
  );
  assert.equal(install.args.request.context, null);
  await openConversation(view, "Campaign check");
  await view.click("Board");
  await view.find(() => h.activeBody()?.textContent.includes("Company"), "company tab");
  await view.click("Sync records 실행");
  await view.find(
    () => h.activeBody()?.querySelector(".addon-script output")?.textContent.startsWith("완료"),
    "company run",
  );
  const calls = await connectorCalls(app.root);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].account, "acct-company");
  assert.equal(calls[0].url, "https://records.example.invalid/records");
  await openConversation(view, "Home check");
  await view.click("Board");
  await view.find(() => h.activeBody()?.textContent.includes("Personal"), "personal tab");
  assert.ok(h.activeBody().querySelector("iframe.addon-frame"), "the add-on still opens");
  await view.click("Sync records 실행");
  const stopped = await view.find(
    () =>
      [...(h.activeBody()?.querySelectorAll(".addon-script output") ?? [])].find((el) =>
        el.textContent.startsWith("중단됨"),
      ),
    "personal stop",
  );
  assert.match(stopped.textContent, /허용되지 않은 커넥터라 외부 호출 전에 멈췄어요/);
  assert.equal((await connectorCalls(app.root)).length, 1, "no external call from Personal");
  assert.equal(
    app.backend.calls.filter(
      (c) => c.command === "artifact_script" && c.args.request.context?.organization === "personal",
    ).length,
    0,
  );
});
