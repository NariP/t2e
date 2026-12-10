import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("saved ideas and rescheduled reminders reach the originating project conversation once across restart", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const project = join(host.root, "Ship notes");
  await mkdir(project);
  await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: project, org: "personal" },
  });
  const code = await buildDesktop();
  let ui = mountDesktop(code, host);
  t.after(() => ui.close());
  await ui.click("Projects");
  await ui.click("Ship notes");
  await ui.click("New conversation");
  await ui.field("Name", "Schedule");
  await ui.click("Save");
  await ui.field("Message", "Use the morning draft");
  await ui.click("Send");
  await ui.click("Save to journal");
  await ui.click("Journal and tasks");
  await ui.click("Edit entry");
  await ui.field("Entry type", "idea");
  await ui.click("Save entry");
  await ui.find(
    () => [...ui.doc.querySelectorAll("article")].some((e) => e.textContent.includes("idea")),
    "stored idea",
  );
  await ui.click("Edit entry");
  await ui.field("Entry type", "reminder");
  const date = new Date();
  date.setSeconds(0, 0);
  date.setHours(date.getHours() + 2);
  const local = (d) =>
    new Date(d.valueOf() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await ui.field("Remind at", local(date));
  await ui.field("Title", "Review the morning draft");
  await ui.click("Save entry");
  await ui.find(() => ui.doc.querySelector("article time[datetime]"), "stored reminder");
  await ui.click("Edit entry");
  date.setHours(date.getHours() + 1);
  await ui.field("Remind at", local(date));
  await ui.click("Save entry");
  await ui.find(
    () => ui.doc.querySelector("article time")?.dateTime === date.toISOString(),
    "saved new due time",
  );
  ui.close();
  ui = mountDesktop(code, host);
  const tick = (now) => host.invoke("journal_fixture_tick", { now });
  const due = Math.floor(date.valueOf() / 1000);
  await tick(due - 1);
  await tick(due);
  await tick(due + 300);
  await ui.click("Projects");
  await ui.click("Ship notes");
  await ui.click("Journal and tasks");
  await ui.find(() => ui.doc.body.textContent.includes("Delivered"), "one-shot delivery");
  await ui.click("Original message");
  await ui.find(
    () =>
      ui.doc
        .querySelector('article[aria-current="location"]')
        ?.textContent.includes("Use the morning draft"),
    "saved original",
  );
  const thread = host.calls.find((v) => v.command === "workspace_run").args.request.id;
  const rows = await host.invoke("workspace_query", { request: { kind: "messages", id: thread } });
  assert.ok(JSON.stringify(rows).includes("⏰ Review the morning draft"), JSON.stringify(rows));
  await ui.click("Today");
  await ui.click("Projects");
  await ui.click("Ship notes");
  await ui.click("Schedule");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some((v) =>
        v.textContent.includes("⏰ Review the morning draft"),
      ),
    "visible reminder",
  );
  assert.equal(
    [...ui.doc.querySelectorAll("article")].filter((v) =>
      v.textContent.includes("⏰ Review the morning draft"),
    ).length,
    1,
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});
