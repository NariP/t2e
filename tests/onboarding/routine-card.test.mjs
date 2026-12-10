import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("a project chat shows the persisted routine card, toggles the same SQLite routine and restores its state on reopen", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const path = await mkdtemp(join(host.root, "routine-project-"));
  const project = (
    await host.invoke("workspace_mutate", {
      request: { kind: "connectProject", org: "personal", path },
    })
  ).id;
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project, title: "Report thread" },
  });
  await host.invoke("routines_control", {
    organization: "personal",
    action: {
      kind: "save",
      id: null,
      enabled: true,
      spec: {
        name: "Daily check",
        project,
        thread: id,
        prompt: "Check status",
        options: { runner: "codex", model: "" },
        trigger: { kind: "clock", at: 1924992000, repeat: "daily" },
      },
    },
  });
  const bundle = await buildDesktop();
  const view = mountDesktop(bundle, host);
  t.after(view.close);
  const name = path.split("/").pop();
  await view.click(name);
  await view.click("Report thread");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "chat");
  await view.field("Message", "/routines");
  await view.click("Send");
  await view.click("Pause Daily check");
  await view.button("Enable Daily check");
  view.close();
  const reopen = mountDesktop(bundle, host);
  t.after(reopen.close);
  await reopen.click(name);
  await reopen.click("Report thread");
  await reopen.button("Enable Daily check");
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});
