import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
test("desktop shares a selected file snapshot for the chosen organization and duration", async (t) => {
  const calls = [];
  const profile = {
    async invoke(command, args = {}) {
      if (command === "read_profile_section" && args.section === "organizations")
        return {
          organizations: [
            { id: "personal", name: "Personal", color: "#334455" },
            { id: "work", name: "Work", color: "#112233" },
          ],
          current: "work",
          accounts: [],
          defaults: [],
        };
      if (command === "read_profile_section" && args.section === "onboarding")
        return { language: "en", chrome: {}, guideFinished: true, runner: "codex" };
      if (command === "remote_control") {
        calls.push(args.action);
        return { url: "https://phone.example.test", devices: [] };
      }
      if (command === "remote_share_preview") {
        calls.push(args);
        return {
          url: "https://phone.example.test/api/preview/example",
          minutes: args.minutes,
          id: "example",
        };
      }
      if (["inbox_action", "workspace_query", "artifact_library", "media_list"].includes(command))
        return [];
      return null;
    },
  };
  const app = mountDesktop(await buildDesktop(), profile);
  t.after(() => app.close());
  await app.click("Remote devices");
  await app.field("Link lifetime (minutes)", "20");
  await app.click("Share a file snapshot");
  await app.find(
    () => app.doc.body.textContent.includes("https://phone.example.test/api/preview/example"),
    "scoped preview link",
  );
  assert.equal(calls.find((row) => row.minutes === 20).org, "work");
  await app.click("Revoke preview");
  assert.ok(calls.some((row) => row.kind === "revokePreview" && row.id === "example"));
  await app.click("Browser");
  await app.field("Website address", "http://127.0.0.1:5174/review");
  await app.click("New tab");
  await app.button("Share local page snapshot");
  await app.field("Link lifetime (minutes)", "3");
  await app.click("Share local page snapshot");
  await app.find(() => calls.some((row) => row.minutes === 3), "selected local page capture");
  const capture = calls.find((row) => row.minutes === 3);
  assert.equal(capture.org, "work");
  assert.match(capture.tab, /^[\da-f-]{36}$/u);
  await app.click("Revoke preview");
  assert.equal(calls.filter((row) => row.kind === "revokePreview").length, 2);
});

test("desktop reviews incoming external client work only through the chosen organization", async (t) => {
  const calls = [];
  let state = "pending";
  const profiles = {
    async invoke(command, args = {}) {
      if (command === "read_profile_section" && args.section === "organizations")
        return {
          organizations: [
            { id: "personal", name: "Personal", color: "#223344" },
            { id: "work", name: "Acme", color: "#112233" },
          ],
          current: "work",
          accounts: [],
          defaults: [],
        };
      if (command === "read_profile_section" && args.section === "onboarding")
        return { language: "en", guideFinished: true, runner: "codex", chrome: {} };
      if (command === "remote_control") {
        const a = args.action;
        calls.push(a);
        if (a.kind === "status")
          return {
            url: "https://mac.example.ts.net",
            devices: [
              {
                id: "client",
                name: "Review client",
                organization: "work",
                writable: true,
                expires: 4100000000,
              },
              {
                id: "other",
                name: "Review client",
                organization: "other",
                writable: true,
                expires: 4100000000,
              },
            ],
          };
        if (a.kind === "clientInbox")
          return [
            {
              id: "request",
              thread: "weekly",
              threadTitle: "Weekly",
              device: "Review client",
              state,
              prompt: "Review latest report",
              response: state === "answered" ? "Approved reviewed text" : null,
            },
          ];
        if (a.kind === "acceptClientRequest") {
          state = "accepted";
          return { state };
        }
        if (a.kind === "respondClientRequest") {
          state = "answered";
          return { state };
        }
        throw Error(a.kind);
      }
      if (["inbox_action", "workspace_query", "artifact_library", "media_list"].includes(command))
        return [];
      return null;
    },
  };
  const app = mountDesktop(await buildDesktop(), profiles);
  t.after(() => app.close());
  await app.click("Remote devices");
  await app.click("Add to conversation draft");
  await app.field("Reviewed response", "Approved reviewed text");
  await app.click("Share reviewed response");
  assert.equal(calls.find((x) => x.kind === "respondClientRequest").org, "work");
  assert.equal(calls.find((x) => x.kind === "acceptClientRequest").org, "work");
});
