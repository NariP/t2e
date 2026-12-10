import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
test("Jobs picker runs once on the selected server, then returns to Mac; Chrome requires the Mac", async (t) => {
  const code = await buildDesktop();
  const calls = [];
  const unknown = [];
  const locations = [
    { id: "mac", name: "This Mac", capabilities: { journal: true, browser: true, github: false } },
    {
      id: "remote",
      name: "Fixture server",
      capabilities: { journal: true, browser: false, github: true },
    },
  ];
  const host = {
    async invoke(command, args = {}) {
      if (command === "today_overview") return { projects: 0, waiting: 0, running: 0, cards: [] };
      if (command === "read_profile_section") {
        if (args.section === "organizations")
          return {
            organizations: [{ id: "personal", name: "Personal", color: "#334455" }],
            accounts: [],
            defaults: [],
            current: "personal",
          };
        if (args.section === "onboarding")
          return { runner: "codex", language: "en", guideFinished: true, chrome: {} };
        return null;
      }
      if (
        [
          "release_status",
          "storage_notice",
          "media_list",
          "artifact_library",
          "onboarding_status",
          "list_releases",
        ].includes(command)
      )
        return command === "artifact_library" || command === "media_list" ? [] : null;
      if (command === "inbox_action" && args.request?.kind === "calendarAgenda")
        return { events: [], unavailable: [] };
      if (command === "inbox_action" && args.request?.kind === "summary") return [];
      if (command === "routines_control" && args.action?.kind === "list") return [];
      if (command === "workspace_query") return [];
      if (command === "jobs_control") {
        const a = args.action;
        if (a.kind === "status") return { jobs: [], stallMinutes: 30 };
        if (a.kind === "conversations") return [];
        if (a.kind === "worker") {
          const r = a.request;
          if (r.kind === "locations") return locations;
          calls.push(r);
          if (r.input.kind === "submit") return { id: r.input.id };
          if (r.input.kind === "state")
            return {
              jobs: [],
              subscriptions: [],
              results: [{ id: "one", source: "job", at: 100, ok: true, value: "fixture accepted" }],
            };
        }
      }
      unknown.push(command);
      throw Error(`Unexpected command ${command}`);
    },
  };
  const view = mountDesktop(code, host);
  t.after(() => view.close());
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  await view.click("Execution queue");
  await view.find(() => view.doc.querySelector('option[value="remote"]'), "server capabilities");
  await view.field("Run on", "remote");
  await view.field("Record", "hello");
  await view.click("Apply");
  await view.find(() => view.doc.body.textContent.includes("fixture accepted"), "server result");
  const submit = calls.find((r) => r.input.kind === "submit");
  assert.equal(submit.location, "remote");
  assert.equal(submit.input.organization, "personal");
  let runOn = [...view.doc.querySelectorAll("label")]
    .find((l) => l.firstChild?.textContent === "Run on")
    .querySelector("select");
  assert.equal(runOn.value, "mac");
  await view.field("Operation", "browserSite");
  runOn = [...view.doc.querySelectorAll("label")]
    .find((l) => l.firstChild?.textContent === "Run on")
    .querySelector("select");
  assert.deepEqual(
    [...runOn.options].map((o) => o.value),
    ["mac"],
  );
  assert.deepEqual(unknown, []);
});
