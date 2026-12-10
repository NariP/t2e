import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("the execution queue saves a calendar routine, pauses it, then creates a dependent routine without invoking an AI or server", async () => {
  const rows = [];
  const calls = [];
  const unexpected = [];
  const ui = mountDesktop(await buildDesktop(), {
    async invoke(cmd, args) {
      if (cmd === "read_profile_section") return null;
      if (cmd === "artifact_library") return [];
      if (cmd === "release_status" || cmd === "storage_notice") return null;
      if (cmd === "jobs_control")
        return args.action.kind === "status" ? { jobs: [], stallMinutes: 30 } : [];
      if (cmd === "workspace_query")
        return args.request.kind === "projects"
          ? [{ id: "p", org: "personal", name: "Work" }]
          : [{ id: "thread", title: "Report history" }];
      if (cmd === "routines_control") {
        assert.equal(args.organization, "personal");
        const a = args.action;
        calls.push(a);
        if (a.kind === "save")
          rows.push({
            id: `r${rows.length}`,
            spec: a.spec,
            enabled: a.enabled,
            nextAt: a.spec.trigger.at,
            last: null,
          });
        if (a.kind === "toggle") rows.find((r) => r.id === a.id).enabled = a.enabled;
        return structuredClone(rows);
      }
      unexpected.push(cmd);
      throw new Error(cmd);
    },
  });
  try {
    await ui.click("Execution queue");
    await ui.find(
      () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
      "personal organization",
    );
    await ui.field("Routine organization", "personal");
    await ui.field("Routine name", "Daily report");
    await ui.find(() => ui.doc.querySelector('option[value="p"]'), "available project");
    await ui.field("Routine project", "p");
    await ui.field("Instructions", "Draft report");
    await ui.find(() => ui.doc.querySelector('option[value="thread"]'), "existing conversation");
    await ui.field("Run in conversation", "thread");
    await ui.field("Scheduled time", "2030-04-02T09:00");
    await ui.field("Repeat", "weekdays");
    assert.deepEqual(
      [...ui.doc.querySelectorAll("form:has([type=datetime-local]) :invalid")].map(
        (i) => i.closest("label")?.firstChild?.textContent,
      ),
      [],
    );
    await ui.click("Save routine");
    await ui.click("Pause Daily report");
    assert.equal(rows[0].enabled, false);
    assert.equal(rows[0].spec.thread, "thread");
    assert.equal(rows[0].spec.trigger.repeat, "weekdays");
    await ui.field("Routine name", "Publish");
    await ui.find(() => ui.doc.querySelector('option[value="p"]'), "available project");
    await ui.field("Routine project", "p");
    await ui.field("Instructions", "Review report");
    await ui.field("Trigger", "after");
    await ui.field("After routine", "r0");
    await ui.field("When it finishes", "always");
    assert.deepEqual(
      [...ui.doc.querySelectorAll("form:has([type=datetime-local]) :invalid")].map(
        (i) => i.closest("label")?.firstChild?.textContent,
      ),
      [],
    );
    await ui.click("Save routine");
    assert.deepEqual({ ...rows[1].spec.trigger }, { kind: "after", parent: "r0", on: "always" });
    assert.deepEqual(unexpected, []);
    assert.equal(calls.filter((a) => a.kind === "save").length, 2);
  } finally {
    ui.close();
  }
});

test("scheduled routines created in the queue deliver once to the selected thread and run the eligible successor", async (t) => {
  const h = await makeWorkspaceHost(t);
  const org = "personal";
  const cmd = (kind, request) => h.invoke(kind, { request });
  const path = await mkdtemp(join(h.root, "reports-"));
  const { id: project } = await cmd("workspace_mutate", { kind: "connectProject", org, path });
  const { id: thread } = await cmd("workspace_mutate", {
    kind: "newThread",
    space: project,
    title: "Report history",
  });
  const rows = () => h.invoke("routines_control", { organization: org, action: { kind: "list" } });
  const ui = mountDesktop(await buildDesktop(), h);
  t.after(ui.close);
  await ui.click("Execution queue");
  await ui.field("Routine organization", org);
  async function fill(name, prompt) {
    await ui.field("Routine name", name);
    await ui.field("Routine project", project);
    await ui.field("Run in conversation", thread);
    await ui.field("Instructions", prompt);
  }
  await fill("Prepare review", "Prepare the report");
  await ui.field("Scheduled time", "2030-04-03T09:00");
  await ui.field("Repeat", "weekly");
  await ui.click("Save routine");
  await ui.button("Edit Prepare review");
  const [parent] = await rows();
  await fill("File review", "File the finished report");
  await ui.field("Trigger", "after");
  await ui.field("After routine", parent.id);
  await ui.field("When it finishes", "success");
  await ui.click("Save routine");
  await ui.button("Edit File review");
  const tick = () => h.invoke("fixture_routine_tick", { at: parent.nextAt });
  assert.equal(await tick(), true);
  assert.equal(await tick(), true);
  assert.equal(await tick(), false);
  const results = await rows();
  assert.equal(results.length, 2);
  assert.ok(results.every((row) => row.last.status === "succeeded"));
  const next = results.find((r) => r.id === parent.id).nextAt;
  assert.ok(next > parent.nextAt);
  await ui.click("Workspace");
  await ui.click(path.split("/").at(-1));
  await ui.click("Report history");
  await ui.find(
    () => ui.doc.body.textContent.includes("Scheduled workflow result: File the finished report"),
    "completed dependent in original thread",
  );
  const history = await cmd("workspace_query", { kind: "messages", id: thread, before: null });
  assert.equal(history.filter((row) => row.role === "assistant").length, 2);
});
