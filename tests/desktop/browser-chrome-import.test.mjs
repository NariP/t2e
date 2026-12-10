import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

const directory = {
  organizations: [
    { id: "personal", name: "Personal", color: "#222222" },
    { id: "org2", name: "Second", color: "#333333" },
  ],
  accounts: [],
  defaults: [],
  current: "personal",
};
const profiles = [
  { id: "Default", label: "Person · Default" },
  { id: "Profile 2", label: "Work · work@example.test" },
];

test("F07-05 the browser screen imports a chosen Chrome profile into the selected organization only on request", async (t) => {
  const calls = [];
  let folderReadable = false;
  const view = mountDesktop(await buildDesktop(), {
    async invoke(command, args = {}) {
      if (command === "read_profile_section" && args.section === "organizations") return directory;
      if (command === "read_profile_section" && args.section === "onboarding")
        return { language: "en", chrome: {}, guideFinished: true, runner: "codex" };
      if (command === "browser_chrome_import") {
        calls.push(structuredClone(args));
        const { kind } = args.action;
        if (kind === "profiles" && !folderReadable)
          throw "Chrome folder is not readable. Choose the Chrome folder.";
        if (kind === "chooseFolder") folderReadable = true;
        if (kind === "profiles" || kind === "chooseFolder")
          return { profiles, remembered: args.org === "org2" ? "Default" : null };
        if (kind === "import") return { imported: 2, sites: 2, skipped: 1 };
      }
      if (command === "inbox_action") return [];
      if (["media_list", "artifact_library", "workspace_query"].includes(command)) return [];
      return null;
    },
  });
  t.after(() => view.close());
  await view.click("Browser");
  assert.equal(calls.length, 0);
  await view.click("Import Chrome logins");
  await view.find(
    () => view.doc.body.textContent.includes("Choose the Chrome folder"),
    "folder error",
  );
  await view.click("Choose Chrome folder");
  assert.deepEqual(calls.at(-1), { org: "personal", action: { kind: "chooseFolder" } });
  await view.field("Chrome profile", "Profile 2");
  assert.equal(calls.filter((c) => c.action.kind === "import").length, 0);
  await view.click("Import into this organization");
  await view.find(
    () => view.doc.body.textContent.includes("Imported 2 cookies for 2 sites"),
    "import result",
  );
  assert.deepEqual(calls.at(-1), {
    org: "personal",
    action: { kind: "import", profile: "Profile 2" },
  });
  assert.ok(view.doc.body.textContent.includes("Skipped 1"));
  await view.field("Browser organization", "org2");
  await view.click("Import Chrome logins");
  const select = await view.find(
    () =>
      [...view.doc.querySelectorAll("select")].find(
        (s) =>
          s.closest("label")?.textContent.startsWith("Chrome profile") && s.value === "Default",
      ),
    "remembered profile",
  );
  assert.equal(select.value, "Default");
  assert.deepEqual(calls.at(-1), { org: "org2", action: { kind: "profiles" } });
});

test("F07-05 an assistant Chrome import block opens the same selection for the conversation organization", async (t) => {
  const host = await makeWorkspaceHost(t);
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Chrome logins" },
  });
  const answer = ["```t2e-chrome-import", "{}", "```"].join("\n");
  await host.invoke("workspace_mutate", {
    request: { kind: "localExchange", id, text: "Bring my Chrome logins", answer },
  });
  const calls = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke(command, args) {
      if (command === "browser_chrome_import") {
        calls.push(structuredClone(args));
        if (args.action.kind === "import")
          return Promise.resolve({ imported: 3, sites: 1, skipped: 0 });
        return Promise.resolve({ profiles, remembered: "Profile 2" });
      }
      return host.invoke(command, args);
    },
  });
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Open Chrome logins");
  const opener = await view.button("Import Chrome logins");
  assert.ok(opener.closest("article"));
  assert.equal(calls.length, 0);
  opener.click();
  await view.find(
    () => [...view.doc.querySelectorAll("article select")].some((s) => s.value === "Profile 2"),
    "remembered profile in chat",
  );
  assert.deepEqual(calls, [{ org: "personal", action: { kind: "profiles" } }]);
  await view.click("Import into this organization");
  await view.find(
    () => view.doc.body.textContent.includes("Imported 3 cookies for 1 site"),
    "chat import result",
  );
  assert.deepEqual(calls.at(-1), {
    org: "personal",
    action: { kind: "import", profile: "Profile 2" },
  });
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});
