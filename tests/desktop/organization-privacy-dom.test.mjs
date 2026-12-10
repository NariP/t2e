import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { template } from "../../src/features/artifacts/author.ts";
import { addOrganization, emptyDirectory } from "../../src/features/organizations/policy.ts";
import { defaults } from "../../src/features/organizations/preferences.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("screen sharing immediately drops previously visible scoped library records and hides device and job names across routes", async (t) => {
  const host = await makeWorkspaceHost(t);
  const org = { ...addOrganization(emptyDirectory(), "studio", "Studio"), current: "studio" };
  await host.invoke("write_profile_section", { section: "organizations", value: org });
  const prefs = defaults();
  prefs.privacy.organizations = ["studio"];
  prefs.privacy.bots = ["hidden-bot"];
  await host.invoke("write_profile_section", { section: "preferences", value: prefs });
  for (const [name, org] of [
    ["Visible connector", "personal"],
    ["Confidential connector", "studio"],
  ])
    await host.invoke("artifact_library", {
      request: {
        op: "create",
        context: { organization: org },
        requestId: crypto.randomUUID(),
        bundle: template("workflow", name),
      },
    });
  const bridge = {
    invoke: (command, args = {}) => {
      if (command === "remote_control")
        return Promise.resolve({
          url: null,
          devices: [
            {
              id: "one",
              name: "Shown phone",
              organization: "personal",
              expires: 4e9,
              writable: false,
            },
            {
              id: "two",
              name: "Private phone",
              organization: "studio",
              expires: 4e9,
              writable: false,
            },
          ],
        });
      if (command === "routines_control") return Promise.resolve([]);
      if (command === "jobs_control")
        return Promise.resolve(
          args.action.kind === "status"
            ? {
                stallMinutes: 30,
                jobs: [
                  ["Public task", "personal", "visible"],
                  ["Private organization task", "studio", "visible"],
                  ["Private bot task", "personal", "hidden-bot"],
                ].map(([title, org, spaceId], i) => ({
                  id: String(i),
                  thread: String(i),
                  title,
                  org,
                  spaceId,
                  kind: "task",
                  state: "complete",
                  stalled: false,
                })),
              }
            : [],
        );
      return host.invoke(command, args);
    },
  };
  const view = mountDesktop(await buildDesktop(), bridge);
  t.after(() => view.close());
  const has = (v) => view.doc.body.textContent.includes(v);
  const toggle = () =>
    view.doc.defaultView.dispatchEvent(
      new view.doc.defaultView.KeyboardEvent("keydown", {
        key: "H",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
  await view.click("Library");
  await view.find(() => has("Confidential connector"), "private artifact before shortcut");
  toggle();
  await view.find(() => !has("Confidential connector"), "filtered open Library");
  await view.field("Organization", "personal");
  await view.find(() => has("Visible connector"), "remaining authorized library record");
  await view.field("Organization", "");
  await view.click("Remote devices");
  await view.find(() => has("Shown phone"), "authorized device");
  assert.equal(has("Private phone"), false);
  await view.click("Execution queue");
  await view.find(() => has("Public task"), "visible task");
  assert.equal(has("Private bot task"), false);
  assert.equal(has("Private organization task"), false);
  toggle();
  await view.find(
    () => has("Private organization task") && has("Private bot task"),
    "restored task list",
  );
});

test("Gmail initially follows the project and changes only its own filter when Personal is selected", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: { ...addOrganization(emptyDirectory(), "studio", "Studio"), current: null },
  });
  const repo = join(host.root, "studio-project");
  await mkdir(repo);
  const project = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "studio" },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project.id, title: "Studio planning" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("studio-project");
  await view.click("Studio planning");
  await view.field("Work panel", "gmail");
  const panel = await view.find(
    () => view.doc.querySelector('[role="tabpanel"]') || view.doc.querySelector(".workbench-panel"),
    "Gmail work panel",
  );
  await view.find(
    () => panel.querySelector('[data-organization="studio"]'),
    "default project organization",
  );
  const select = [...panel.querySelectorAll("label")].find(
    (el) => el.firstChild?.textContent.trim() === "Organization",
  ).control;
  select.value = "personal";
  select.dispatchEvent(new view.doc.defaultView.Event("change", { bubbles: true }));
  await view.find(
    () => panel.querySelector('[data-organization="personal"]'),
    "explicit panel choice",
  );
  assert.equal(
    (await host.invoke("read_profile_section", { section: "organizations" })).current,
    null,
  );
  assert.ok(view.doc.body.textContent.includes("Studio planning"));
});
