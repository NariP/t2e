import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { deploymentConnector } from "../../src/features/deployments/connectors.ts";
import { bindConnector } from "../../src/features/organizations/connector-policy.ts";
import { emptyDirectory, saveAccount } from "../../src/features/organizations/policy.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("installed deployment panel reads seven scoped services, previews writes and handles changed cloud state", async (t) => {
  const host = await makeWorkspaceHost(t);
  const asset = async (path) =>
    JSON.parse(await readFile(join("addons/deployment-dashboard", path), "utf8"));
  const manifest = await asset("artifact.json");
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:/fixture/deploy",
      context: null,
      bundle: {
        manifest,
        files: { "panels/deployments.json": await asset("panels/deployments.json") },
      },
    },
  });
  let dir = emptyDirectory();
  for (const [s, target, region] of [
    ["build", "studio", "global"],
    ["actions", "demo/example", ""],
    ["vercel", "demo", ""],
    ["run", "studio", "us-east1"],
    ["compute", "studio", ""],
    ["oci", "ocid1.compartment.fixture", "us-ashburn-1"],
    ["pipeline", "ocid1.pipeline.fixture", "us-ashburn-1"],
  ]) {
    const bundle = deploymentConnector(s, target, region);
    const item = await host.invoke("artifact_library", {
      request: {
        op: "create",
        context: { organization: "personal" },
        bundle,
        requestId: crypto.randomUUID(),
      },
    });
    const key = crypto.randomUUID();
    dir = bindConnector(
      saveAccount(dir, { id: key, label: s, service: s, scope: ["personal"], owner: "personal" }),
      { organization: "personal", connectorId: item.id, origin: bundle.manifest.baseUrl },
      s,
      key,
    );
  }
  await host.invoke("write_profile_section", { section: "organizations", value: dir });
  await writeFile(join(host.root, "fixture-deploy.json"), JSON.stringify({ pending: true }));
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Deployments");
  await view.find(
    () => [...view.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "organization choices",
  );
  await view.field("Deployment organization", "personal");
  await view.click("Refresh deployment status");
  for (const label of [
    "build-1",
    "Weekly build",
    "Production",
    "My Vercel app",
    "demo-service",
    "small-vm",
    "Oracle sandbox",
    "Release pipeline",
  ])
    await view.find(() => view.doc.body.textContent.includes(label), label);
  const writes = async () =>
    (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((v) => JSON.parse(v))
      .filter((v) => v.method === "POST");
  await view.click("Review approve · build-1");
  await view.click("Cancel release");
  assert.deepEqual(await writes(), []);
  await view.click("Review reject · build-1");
  await view.click("Confirm reject");
  await view.find(
    () => view.doc.body.textContent.includes("Completed reject"),
    "cloud build decision",
  );
  await view.click("Review approve · build-1");
  await view.click("Confirm approve");
  await view.find(
    () => view.doc.body.textContent.includes("no longer awaiting"),
    "stale build decision",
  );
  assert.equal((await writes()).length, 1);
  await view.click("Review dispatch · Weekly build");
  await view.field("Workflow branch or tag", "main");
  await view.click("Confirm dispatch");
  await view.find(
    () => view.doc.body.textContent.includes("Completed dispatch"),
    "workflow dispatch",
  );
  await view.click("Review approve-environment · Production");
  await view.click("Confirm approve-environment");
  await view.find(
    () => view.doc.body.textContent.includes("Completed approve-environment"),
    "environment review",
  );
  await view.click("Review redeploy · My Vercel app");
  await view.click("Confirm redeploy");
  await view.find(() => view.doc.body.textContent.includes("Completed redeploy"), "Vercel release");
  await view.click("Review promote · My Vercel app");
  await view.click("Confirm promote");
  await view.find(
    () => view.doc.body.textContent.includes("Completed promote"),
    "Vercel production promotion",
  );
  await view.click("Review release · Release pipeline");
  await view.click("Confirm release");
  await view.find(() => view.doc.body.textContent.includes("Completed release"), "OCI deployment");
  assert.equal((await writes()).length, 6);
});
test("installed Compose panel lists the worker's registered recipes, cancels, reviews one, and restores the server receipt", async (t) => {
  const host = await makeWorkspaceHost(t);
  const asset = async (path) =>
    JSON.parse(await readFile(join("addons/deployment-dashboard", path), "utf8"));
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:/fixture/compose",
      context: null,
      bundle: {
        manifest: await asset("artifact.json"),
        files: { "panels/deployments.json": await asset("panels/deployments.json") },
      },
    },
  });
  let approved = 0;
  const rev = "d".repeat(64);
  const code = await buildDesktop();
  const bridge = {
    invoke: async (command, args) => {
      if (command !== "jobs_control") return host.invoke(command, args);
      const r = args.action.request;
      assert.equal(args.action.kind, "worker");
      assert.equal(r.organization, "personal");
      if (r.kind === "locations")
        return [
          { id: "mac", name: "This Mac" },
          { id: "server", name: "Fixture server" },
        ];
      assert.equal(r.location, "server");
      assert.equal(r.input.organization, "personal");
      if (r.input.kind === "composeRecipes") return { recipes: ["blog", "web-app"] };
      assert.equal(r.input.recipe, "web-app");
      if (r.input.kind === "composePreview")
        return { state: "preview", ticket: "t1", revision: rev, services: ["frontend"] };
      if (r.input.kind === "composeCommit") {
        assert.equal(r.input.ticket, "t1");
        approved += 1;
        return { state: "queued", ticket: "t1", revision: rev };
      }
      assert.equal(r.input.kind, "composeStatus");
      return { state: approved ? "complete" : "none", revision: rev };
    },
  };
  const open = async () => {
    const view = mountDesktop(code, bridge);
    await view.click("Deployments");
    await view.find(
      () => [...view.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
      "organizations",
    );
    await view.field("Deployment organization", "personal");
    await view.click("Compose servers");
    await view.find(
      () => [...view.doc.querySelectorAll("option")].some((o) => o.value === "web-app"),
      "registered recipes",
    );
    await view.field("Server recipe", "web-app");
    return view;
  };
  const one = await open();
  t.after(() => one.close());
  await one.click("Preview Compose deployment");
  await one.find(() => one.doc.body.textContent.includes("frontend"), "reviewed services");
  await one.click("Cancel Compose deployment");
  assert.equal(approved, 0);
  await one.click("Preview Compose deployment");
  await one.click("Confirm Compose deployment");
  await one.find(() => one.doc.body.textContent.includes("queued"), "queue receipt");
  const two = await open();
  t.after(() => two.close());
  await two.click("Refresh Compose receipt");
  await two.find(() => two.doc.body.textContent.includes("complete"), "completed server job");
  assert.equal(approved, 1);
});
test("Compose panel explains how to register a recipe when the worker has none", async (t) => {
  const host = await makeWorkspaceHost(t);
  const asset = async (path) =>
    JSON.parse(await readFile(join("addons/deployment-dashboard", path), "utf8"));
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:/fixture/compose",
      context: null,
      bundle: {
        manifest: await asset("artifact.json"),
        files: { "panels/deployments.json": await asset("panels/deployments.json") },
      },
    },
  });
  const sent = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke: async (command, args) => {
      if (command !== "jobs_control") return host.invoke(command, args);
      const r = args.action.request;
      if (r.kind === "locations") return [{ id: "server", name: "Fixture server" }];
      sent.push(r.input.kind);
      return { recipes: [] };
    },
  });
  t.after(() => view.close());
  await view.click("Deployments");
  await view.find(
    () => [...view.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "organizations",
  );
  await view.field("Deployment organization", "personal");
  await view.click("Compose servers");
  await view.find(() => view.doc.body.textContent.includes("link-compose"), "registration hint");
  assert.equal(view.doc.body.textContent.includes("Preview Compose deployment"), false);
  assert.deepEqual(sent, ["composeRecipes"]);
});
