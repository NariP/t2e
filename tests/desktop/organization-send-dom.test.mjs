import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { template } from "../../src/features/artifacts/author.ts";
import { bindConnector } from "../../src/features/organizations/connector-policy.ts";
import {
  addOrganization,
  emptyDirectory,
  saveAccount,
} from "../../src/features/organizations/policy.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("Today All pauses for the destination, then submits once with its permitted account", async (t) => {
  const host = await makeWorkspaceHost(t);
  let orgs = addOrganization(emptyDirectory(), "studio", "Studio");
  for (const organization of ["personal", "studio"]) {
    await host.invoke("workspace_mutate", {
      request: { kind: "newBot", name: `${organization} helper`, org: organization },
    });
    const id = crypto.randomUUID();
    orgs = saveAccount(orgs, {
      id,
      label: "Writer",
      service: "mail",
      owner: organization,
      scope: [organization],
    });
    const bundle = template("connector", "Mail");
    bundle.manifest.baseUrl = "https://mail.example.invalid";
    bundle.manifest.actions = [
      { id: "send", title: "Send report", operation: "create", path: "/reports" },
    ];
    bundle.manifest.requiresAuth = true;
    const row = await host.invoke("artifact_library", {
      request: { op: "create", bundle, context: { organization }, requestId: crypto.randomUUID() },
    });
    orgs = bindConnector(
      orgs,
      { organization, origin: bundle.manifest.baseUrl, connectorId: row.id },
      "mail",
      id,
    );
  }
  await host.invoke("write_profile_section", { section: "organizations", value: orgs });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Daily" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.button("personal helper");
  await view.button("studio helper");
  await view.click("Daily");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "ready conversation");
  await view.field("Message", 'connector run Mail | send | {"report":"weekly"}');
  await view.click("Send");
  await view.button("Studio");
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await view.click("Studio");
  await view.button("Approve action");
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await view.click("Approve action");
  await view.find(() => view.doc.body.textContent.includes("Fixture response"), "delivery receipt");
  const sent = (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].account, orgs.accounts.find((a) => a.owner === "studio").id);
});

test("project sends recheck account scope, connector override, organization default and remembered choice", async (t) => {
  const host = await makeWorkspaceHost(t);
  const save = (value) => host.invoke("write_profile_section", { section: "organizations", value });
  const read = () => host.invoke("read_profile_section", { section: "organizations" });
  const url = "https://mail.example.invalid";
  let state = addOrganization(
    addOrganization(emptyDirectory(), "a", "Company A"),
    "b",
    "Company B",
  );
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const account = (id, label, scope) => ({ id, label, owner: "personal", scope, service: "mail" });
  state = saveAccount(state, account(first, "First", ["personal", "a", "b"]));
  const binds = {};
  for (const [org, names] of [
    ["a", ["Ordinary", "Override"]],
    ["b", ["Ordinary"]],
  ]) {
    for (const name of names) {
      const bundle = template("connector", name);
      Object.assign(bundle.manifest, {
        baseUrl: url,
        requiresAuth: true,
        actions: [{ id: "send", title: "Send report", operation: "create", path: "/reports" }],
      });
      const row = await host.invoke("artifact_library", {
        request: {
          op: "create",
          bundle,
          context: { organization: org },
          requestId: crypto.randomUUID(),
        },
      });
      const ref = { organization: org, connectorId: row.id, origin: url };
      binds[org + name] = ref;
      state = bindConnector(state, ref, "mail");
    }
  }
  state = saveAccount(state, account(first, "First", ["personal", "a"]));
  await save(state);
  for (const [org, name] of [
    ["a", "Company A"],
    ["b", "Company B"],
  ]) {
    const space = await host.invoke("workspace_mutate", { request: { kind: "newBot", name, org } });
    await host.invoke("workspace_mutate", {
      request: { kind: "newThread", space: space.id, title: `Mail ${org}` },
    });
  }
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("Company A");
  await view.click("Mail a");
  const send = async (name) => {
    await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "chat ready");
    await view.field("Message", `connector run ${name} | send | {}`);
    await view.click("Send");
  };
  const calls = async () =>
    JSON.parse(
      `[${(await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8")).trim().split("\n").join(",")}]`,
    );
  const submit = async (count) => {
    await view.click("Approve action");
    await view.find(
      () =>
        view.doc.querySelector("output")?.textContent.includes("Fixture response") ||
        [...view.doc.querySelectorAll("output")].some((e) =>
          e.textContent.includes("Fixture response"),
        ),
      "native execution result",
    );
    assert.equal((await calls()).length, count);
  };
  await send("Ordinary");
  await submit(1);
  await save(saveAccount(await read(), account(second, "Second", ["personal", "a"])));
  await send("Ordinary");
  await view.click(`Second · ${second.slice(0, 8)}`);
  await submit(2);
  await send("Ordinary");
  await submit(3);
  await save(bindConnector(await read(), binds.aOverride, "mail", first));
  await send("Override");
  await submit(4);
  assert.deepEqual(
    (await calls()).map((r) => r.account),
    [first, second, second, first],
  );
  await view.click("Company B");
  await view.click("Mail b");
  await send("Ordinary");
  await view.find(
    () => view.doc.body.textContent.includes("no longer available"),
    "denied out-of-scope account",
  );
  assert.equal((await calls()).length, 4);
  await view.click("Company A");
  await view.click("Mail a");
  await send("Override");
  await view.button("Approve action");
  await save(saveAccount(await read(), account(first, "First", ["personal"])));
  await view.click("Approve action");
  await view.find(
    () => view.doc.querySelector("[role=alert]")?.textContent.includes("scope has changed"),
    "native revocation at send",
  );
  assert.equal((await calls()).length, 4);
});
