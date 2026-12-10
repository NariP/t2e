import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { template } from "../../src/features/artifacts/author.ts";
import { emptyDirectory, setCurrent } from "../../src/features/organizations/policy.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { buildFixtureBinary, buildWorkerBinary, host } from "./fixture-host.mjs";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check) {
  for (let n = 0; n < 100; n++) {
    const v = await check();
    if (v) return v;
    await pause(100);
  }
  throw Error("Worker did not reach the expected state");
}
test("Mac restart keeps the server's bot job, routine and installed event add-on independent of the next local task", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-worker-lifecycle-"));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const server = join(root, "server");
  const binary = buildWorkerBinary();
  assert.ok(binary);
  const bridgeBin = buildFixtureBinary("workspace-fixture");
  const env = { T2E_FIXTURE_WORKER_BIN: binary };
  const code = await buildDesktop();
  const app = spawn(binary, ["serve"], { env: { T2E_WORKER_ROOT: server }, stdio: "ignore" });
  const closed = new Promise((r) => app.once("close", r));
  const rpc = (input) => {
    const out = spawnSync(binary, ["rpc"], {
      env: { T2E_WORKER_ROOT: server },
      input: JSON.stringify(input),
      encoding: "utf8",
    });
    if (out.error) throw out.error;
    const r = JSON.parse(out.stdout);
    if (!r.ok) throw Error(r.error);
    return r.value;
  };
  let client = host(bridgeBin, root, env);
  let view;
  t.after(async () => {
    view?.close();
    await client.close();
    app.kill("SIGCONT");
    app.kill();
    await closed;
    await rm(root, { force: true, recursive: true });
  });
  await until(() => rpc({ kind: "describe", organization: "personal" }).serviceRunning);
  const org = "personal";
  const req = (request) => client.invoke("jobs_control", { action: { kind: "worker", request } });
  const remote = async (location, input) =>
    req({ kind: "run", organization: org, location, input: { ...input, organization: org } });
  const { id: location } = await req({
    kind: "connect",
    organization: org,
    name: "Fixture Linux",
    alias: "fixture-worker",
  });
  await client.invoke("write_profile_section", {
    section: "organizations",
    value: setCurrent(emptyDirectory(), "personal"),
  });
  const bundle = template("addon", "Server events", "headless event recording");
  bundle.files["scripts/main.json"] = {
    type: "journalEvent",
    topic: "release",
    prefix: "Received ",
  };
  const item = await client.invoke("artifact_library", {
    request: { op: "install", origin: "local:server-events", bundle, context: null },
  });
  const { id: bot } = await client.invoke("workspace_mutate", {
    request: { kind: "newBot", name: "Server helper", org },
  });
  await client.invoke("workspace_mutate", {
    request: { kind: "newThread", space: bot, title: "Process work" },
  });
  function mount() {
    const ui = mountDesktop(code, client);
    Object.defineProperty(ui.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
    return ui;
  }
  view = mount();
  await view.click("Library");
  const row = await view.find(
    () =>
      [...view.doc.querySelectorAll("button")].find((b) => b.textContent.includes("Server events")),
    "installed add-on",
  );
  row.click();
  await view.field("Add-on location", location);
  await view.click("Enable on this location");
  await view.button("Disable on this location");
  await view.click("Workspace");
  await view.click("Server helper");
  await view.click("Process work");
  await view.click("Task location");
  await view.field("Task type", "record");
  app.kill("SIGSTOP");
  await view.field("This task runs on", location);
  await view.field("Message", "Server job");
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Accepted on Fixture Linux"),
    "remote chat receipt",
  );
  const place = [...view.doc.querySelectorAll("label")].find(
    (e) => e.firstChild?.textContent.trim() === "This task runs on",
  ).control;
  assert.equal(place.value, "mac");
  await view.field("Message", "Mac job");
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Accepted on This Mac"),
    "local chat receipt",
  );
  assert.ok((await remote("mac", { kind: "state" })).results.some((r) => r.value === "Mac job"));
  const at = Math.ceil(Date.now() / 1000) + 3;
  await remote(location, {
    kind: "submit",
    id: "night-report",
    operation: { kind: "record", text: "Scheduled report" },
    when: { kind: "routine", at, everySeconds: 60 },
  });
  view.close();
  view = null;
  await client.close();
  assert.ok(
    !rpc({ kind: "state", organization: org }).results.some((r) => r.value === "Server job"),
  );
  app.kill("SIGCONT");
  const event = {
    kind: "addon",
    organization: org,
    request: { op: "event", addon: item.id, id: "incoming", topic: "release", text: "example" },
  };
  assert.equal(rpc(event).replayed, false);
  assert.equal(rpc(event).replayed, true);
  await until(() =>
    rpc({ kind: "state", organization: org }).results.some((r) => r.value === "Scheduled report"),
  );
  client = host(bridgeBin, root, env);
  view = mount();
  await view.click("Library");
  (
    await view.find(
      () =>
        [...view.doc.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Server events"),
        ),
      "restored add-on",
    )
  ).click();
  await view.field("Add-on location", location);
  await view.click("Disable on this location");
  await view.button("Enable on this location");
  await view.click("Execution queue");
  await view.field("Inspect location", location);
  await view.click("Refresh results");
  await view.find(
    () =>
      view.doc.body.textContent.includes("Received example") &&
      view.doc.body.textContent.includes("Server job"),
    "desktop worker receipts",
  );
  const results = (await remote(location, { kind: "state" })).results.map((r) => r.value);
  assert.equal(results.filter((v) => v === "Received example").length, 1);
  assert.ok(results.includes("Scheduled report"));
  assert.ok(results.includes("Server job"));
  assert.ok(!results.includes("Mac job"));
  assert.throws(
    () => rpc({ ...event, request: { ...event.request, id: "later" } }),
    /inactive|match/,
  );
});
