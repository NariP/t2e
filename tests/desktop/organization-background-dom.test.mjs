import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { defaults } from "../../src/features/organizations/preferences.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { buildFixtureBinary, makeWorkspaceHost, host as reopen } from "./fixture-host.mjs";
test("project conversation queues three reviewed local render commands, runs two at once and publishes three completion messages", async (t) => {
  const host = await makeWorkspaceHost(t);
  const prefs = defaults();
  prefs.privacy.organizations = ["personal"];
  await host.invoke("write_profile_section", { section: "preferences", value: prefs });
  const repo = join(host.root, "clip-project");
  await mkdir(repo);
  const script = "node render.cjs";
  await writeFile(join(repo, "package.json"), JSON.stringify({ scripts: { render: script } }));
  await writeFile(
    join(repo, "render.cjs"),
    "const fs=require('node:fs');fs.appendFileSync('started','one\\n');const deadline=Date.now()+45000;const t=setInterval(()=>{if(Date.now()>deadline||fs.existsSync('release')){clearInterval(t);console.log('synthetic render done')}},40)",
  );
  const { id: space } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  const { id: thread } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space, title: "Renders" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("clip-project");
  await view.click("Renders");
  await view.click("Terminal and servers");
  await view.click("Background commands");
  await view.click("Review background render");
  await view.click("Cancel background command");
  assert.equal(host.calls.filter((c) => c.args.action?.op === "submit").length, 0);
  for (let i = 0; i < 3; i++) {
    await view.click("Review background render");
    await view.click("Queue background command");
    await view.find(
      () => view.doc.querySelectorAll("[data-background-job]").length === i + 1,
      "queued job",
    );
  }
  let activeHost = host;
  const states = () => activeHost.invoke("project_background", { thread, action: { op: "list" } });
  for (let i = 0; i < 100; i++) {
    if (
      (await readFile(join(repo, "started"), "utf8").catch(() => "")).trim().split("\n").length ===
      2
    )
      break;
    await new Promise((r) => setTimeout(r, 40));
  }
  let list = await states();
  assert.equal(list.jobs.filter((j) => j.state === "running").length, 2);
  assert.equal(list.jobs.filter((j) => j.state === "queued").length, 1);
  view.doc.defaultView.dispatchEvent(
    new view.doc.defaultView.KeyboardEvent("keydown", {
      key: "H",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
  await view.find(
    () => !view.doc.body.textContent.includes("clip-project"),
    "running work hidden during screen sharing",
  );
  await view.click("Settings");
  const binary = buildFixtureBinary("workspace-fixture");
  await host.close();
  activeHost = reopen(binary, host.root);
  t.after(() => activeHost.close());
  assert.equal((await states()).jobs.filter((j) => j.state === "running").length, 2);
  await writeFile(join(repo, "release"), "yes");
  for (let i = 0; i < 120; i++) {
    list = await states();
    if (list.jobs.every((j) => j.state === "complete")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(list.jobs.filter((j) => j.state === "complete").length, 3);
  assert.ok(list.jobs.every((j) => j.output.includes("synthetic render done")));
  const notes = await activeHost.invoke("workspace_query", {
    request: { kind: "messageFeed", id: thread },
  });
  assert.equal(notes.messages.filter((m) => m.text.includes("render · complete")).length, 3);
});
