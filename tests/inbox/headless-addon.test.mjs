import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { serviceBundle } from "../../src/features/artifacts/author.ts";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("a headless support add-on replies using the company lookup, then records a revoked scope without reading or replying", async (t) => {
  const host = await makeWorkspaceHost(t);
  const org = "studio";
  const invoke = (op, args) => host.invoke(op, { request: args });
  const addon = await invoke("artifact_library", {
    op: "install",
    origin: "local:fixture-replies",
    context: null,
    bundle: {
      manifest: {
        schemaVersion: 1,
        kind: "addon",
        name: "Support desk",
        version: "1.0.0",
        packageId: "fixture.support",
        panels: [],
        headers: [],
        scripts: ["scripts/reply.json"],
      },
      files: { "scripts/reply.json": { type: "inboxLookup", prefix: "CASE-", field: "reply" } },
    },
  });
  const slack = await invoke("artifact_library", {
    op: "create",
    context: { organization: org },
    requestId: randomUUID(),
    bundle: serviceBundle("slack"),
  });
  const db = await invoke("artifact_library", {
    op: "create",
    context: { organization: org },
    requestId: randomUUID(),
    bundle: {
      manifest: {
        schemaVersion: 1,
        kind: "connector",
        provider: "recordLookup",
        requiresAuth: true,
        name: "Read-only cases",
        version: "1.0.0",
        packageId: "fixture.case-records",
        baseUrl: "https://case-db.example",
        actions: [{ id: "lookup", title: "Look up case", path: "/cases", operation: "read" }],
      },
      files: {},
    },
  });
  const accounts = [slack, db].map((c, i) => ({
    id: randomUUID(),
    label: i ? "Case reader" : "Slack bot",
    owner: org,
    scope: [org],
    service: i ? "case-db" : "slack",
  }));
  for (const account of accounts)
    await host.invoke("store_key", { id: account.id, value: "fixture-only" });
  const settings = {
    current: org,
    organizations: [
      { id: "personal", name: "Personal", color: "#487b69" },
      { id: org, name: "Studio", color: "#487b69" },
    ],
    accounts,
    defaults: [],
    connectorBindings: [slack, db].map((c, i) => ({
      connectorId: c.id,
      organization: org,
      origin: c.bundle.manifest.baseUrl,
      service: accounts[i].service,
      keyId: accounts[i].id,
    })),
  };
  const store = () =>
    host.invoke("write_profile_section", { section: "organizations", value: settings });
  await store();
  const source = await invoke("inbox_action", {
    kind: "saveSource",
    organization: org,
    name: "Customer channel",
    service: "slack",
    connector: slack.id,
    revision: slack.revision,
    readAction: "collect",
    replyAction: "reply",
    account: accounts[0].id,
    target: "C123",
    place: "Support",
  });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Library");
  const open = async () => {
    const b = await ui.find(
      () =>
        [...ui.doc.querySelectorAll("button")].find(
          (v) => v.textContent.includes("Support desk") && v.textContent.includes("v1."),
        ),
      "installed support add-on",
    );
    b.click();
  };
  await open();
  await ui.field("Inquiry source", source.id);
  await ui.field("Read-only connector", db.id);
  await ui.field("Lookup account", accounts[1].id);
  await ui.click("Enable automatic replies");
  await ui.find(() => ui.doc.body.textContent.includes("Replies enabled"), "enabled");
  await ui.click("Connections");
  const chatSetting = async (message, expected) => {
    await ui.field("Message", message);
    await ui.click("Send");
    await ui.find(
      () =>
        [...ui.doc.querySelectorAll("main output")].some((el) => el.textContent.includes(expected)),
      expected,
    );
  };
  await chatSetting(
    "settings get account.case-db.default",
    `account.case-db.default = ${accounts[1].id} · Studio`,
  );
  await chatSetting(
    `settings set account.case-db.default ${accounts[1].id}`,
    `account.case-db.default = ${accounts[1].id} · Studio`,
  );
  const binding = `connector.${db.id}.account`;
  await chatSetting(`settings set ${binding} off`, `${binding} = off · Studio`);
  await chatSetting(
    `settings set ${binding} ${accounts[1].id}`,
    `${binding} = ${accounts[1].id} · Studio`,
  );
  const key = `addon.inquiries.${addon.id}`;
  const configured = ["on", source.id, db.id, accounts[1].id].join(" ");
  await chatSetting(`settings get ${key}`, `${key} = ${configured} · Studio`);
  await chatSetting(`settings set ${key} off`, `${key} = off · Studio`);
  await chatSetting(`settings set ${key} ${configured}`, `${key} = ${configured} · Studio`);
  await ui.click("Inbox");
  const incoming = async (n) => {
    await writeFile(
      join(host.root, "fixture-support.json"),
      JSON.stringify({ text: `Please check CASE-${n}`, ts: `${n}.1` }),
    );
    return host.invoke("inbox_sync", { organization: org, id: source.id });
  };
  await incoming(301);
  await incoming(301);
  settings.accounts[1].scope = [];
  await store();
  await incoming(302);
  const calls = (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  assert.deepEqual(
    calls
      .filter((c) => c.url.includes("case-db.example"))
      .map((c) => [c.method, new URL(c.url).searchParams.get("reference"), c.account]),
    [["GET", "CASE-301", accounts[1].id]],
  );
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.includes("slack.com")).length, 1);
  await ui.click("Library");
  await open();
  await ui.find(
    () => ui.doc.body.textContent.includes("blocked") && ui.doc.body.textContent.includes("sent"),
    "run history",
  );
  const status = await invoke("inbox_automation", {
    op: "status",
    organization: org,
    addon: addon.id,
  });
  assert.deepEqual(
    status.runs.map((r) => r.state),
    ["blocked", "sent"],
  );
  assert.ok(status.runs[0].detail.length > 0);
});
