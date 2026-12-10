import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { template } from "../../src/features/artifacts/author.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("the shield persists three conversation modes and the native connector enforces each one", async (t) => {
  const host = await makeWorkspaceHost(t);
  const path = join(host.root, "shield-fixture");
  await mkdir(path);
  const mutate = (request) => host.invoke("workspace_mutate", { request });
  const { id: space } = await mutate({ kind: "connectProject", path, org: "personal" });
  const { id } = await mutate({ kind: "newThread", space, title: "Shield matrix" });
  const { id: other } = await mutate({ kind: "newThread", space, title: "Other shield" });
  const bundle = template("connector", "Local check");
  bundle.manifest.baseUrl = "https://mail.example.invalid";
  bundle.manifest.actions = [
    { id: "read", title: "Read", operation: "read", path: "/records" },
    { id: "append", title: "Append", operation: "create", path: "/records" },
  ];
  bundle.manifest.requiresAuth = false;
  const context = { organization: "personal", project: space };
  const artifact = await host.invoke("artifact_library", {
    request: { op: "create", bundle, context, requestId: crypto.randomUUID() },
  });
  const code = await buildDesktop();
  const open = async () => {
    const ui = mountDesktop(code, host);
    t.after(ui.close);
    await ui.click("Workspace");
    await ui.click("shield-fixture");
    await ui.click("Shield matrix");
    return ui;
  };
  const ui = await open();
  const run = (action, confirmed = false) =>
    host.invoke("run_artifact_action", {
      call: {
        id: artifact.id,
        revision: artifact.revision,
        threadId: id,
        requestId: crypto.randomUUID(),
        action,
        context,
        mode: "allow",
        confirmed,
      },
    });
  const current = (thread) =>
    host.invoke("workspace_query", { request: { kind: "thread", id: thread } });
  for (const [mode, read, write] of [
    ["risky", true, false],
    ["allow", true, true],
    ["ask", false, false],
  ]) {
    const select = await ui.field("🛡 Approval", mode);
    await ui.find(() => !select.disabled, "saved mode");
    assert.equal((await current(id)).permission, mode);
    if (read) await run("read");
    else await assert.rejects(run("read"), /confirmation/i);
    if (write) await run("append");
    else await assert.rejects(run("append"), /confirmation/i);
    await run("append", true);
  }
  assert.equal((await current(other)).permission, "risky");
  ui.close();
  const reopened = await open();
  const shield = await reopened.find(
    () => [...reopened.doc.querySelectorAll("select")].find((e) => e.value === "ask"),
    "saved shield",
  );
  assert.equal(shield.value, "ask");
});
