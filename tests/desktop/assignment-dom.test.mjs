import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("a bot assigns a local runner to its organization’s project, reports back and opens the related conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const folder = await mkdtemp(join(host.root, "team-project-"));
  const { id: project } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: folder, org: "personal" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Bots");
  await view.click("Create bot");
  await view.field("Name", "Planner");
  await view.click("Save");
  await view.button("Planner");
  await view.click("New conversation");
  await view.field("Name", "Planning");
  await view.click("Save");
  await view.click("Project tasks");
  await view.field("Target project", project);
  await view.field("Assignment", "Write a progress report");
  await view.click("Start project task");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Local runner response"),
      ),
    "report in original bot thread",
  );
  await view.click("Write a progress report");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("h3")].some((h) => h.textContent === "Write a progress report"),
    "linked project conversation",
  );
  await view.find(
    () =>
      [...view.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Local runner response"),
      ),
    "answer in project",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});

test("Today starts a task in the selected project and displays its completion in the originating conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const act = (request) => host.invoke("workspace_mutate", { request });
  const org = "personal";
  const { id: project } = await act({
    kind: "connectProject",
    path: await mkdtemp(join(host.root, "review-")),
    org,
  });
  const { id: thread } = await act({
    kind: "newThread",
    space: "today:personal",
    title: "Today planning",
  });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.field("Organization", org);
  await ui.click("Today planning");
  await ui.click("Project tasks");
  await ui.field("Target project", project);
  await ui.field("Assignment", "Check the local report");
  await ui.click("Start project task");
  await ui.find(
    () =>
      Array.from(ui.doc.querySelectorAll("article")).some((a) =>
        a.textContent.includes("Local runner response"),
      ),
    "project reply in Today",
  );
  const links = await host.invoke("workspace_query", {
    request: { kind: "relations", id: thread },
  });
  assert.equal(links.length, 1);
  assert.equal(links[0].parent, thread);
  assert.equal(links[0].childSpace, project);
  assert.equal(links[0].state, "done");
  assert.equal(host.calls.filter((v) => v.command === "workspace_run").length, 1);
});
