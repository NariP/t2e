import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
test("embedded browser navigation stays with the chosen organization and hides on exit", async (t) => {
  const calls = [];
  let skill = "";
  const host = {
    async invoke(command, args = {}) {
      if (command === "read_profile_section" && args.section === "organizations")
        return {
          organizations: [
            { id: "personal", name: "Personal", color: "#222222" },
            { id: "org2", name: "Second", color: "#333333" },
          ],
          accounts: [],
          defaults: [],
          current: "personal",
        };
      if (command === "read_profile_section" && args.section === "onboarding")
        return { language: "en", chrome: {}, guideFinished: true, runner: "codex" };
      if (command === "jobs_control" && args.action.kind === "conversations")
        return [{ id: "conversation", title: "Report", name: "Work" }];
      if (command === "workspace_query" && args.request.kind === "projects")
        return [{ id: "project", name: "Source", path: "/synthetic", org: "personal" }];
      if (command === "runner_skills")
        return skill
          ? [
              {
                name: "Report",
                scope: "Project",
                folder: ".agents/skills:t2e-browser-report",
                enabled: true,
              },
            ]
          : [];
      if (command === "runner_skill_change") {
        if (args.change.op === "create") {
          skill = args.change.content;
          calls.push(args);
          return {};
        }
        return { content: skill };
      }
      if (command === "chrome_open_url") {
        calls.push({ kind: "normalChrome", ...args });
        return null;
      }
      if (command === "browser_page") {
        calls.push({ ...args.action, page: true, org: args.org, tab: args.tab });
        if (args.action.kind === "receipts")
          return [{ origin: "https://first.example.test", at: 1000, state: "dispatched" }];
        if (args.action.kind === "publish") return { state: "dispatched" };

        return {
          upload: true,
          buttons: ["Show details"],
          publish: {
            ticket: "fixture-ticket",
            count: 1,
            destination: "https://first.example.test/publish",
          },
          title: "fixture page",
          heading: "Page title",
          links: [{ url: "https://first.example.test/docs", label: "Documentation" }],
          search: true,
          started: 105,
        };
      }
      if (command === "browser_login") {
        calls.push({ kind: args.action.kind, login: true, org: args.org, tab: args.tab });
        return {
          origin: "https://first.example.test",
          accounts: [{ id: "account", label: "My portal" }],
          ticket: "single-use",
        };
      }
      if (command === "browser_form") {
        calls.push({ ...args.action, org: args.org, form: true });
        if (args.action.kind === "read") return { name: "Fixture Name" };
        if (args.action.kind === "preview")
          return {
            ticket: "fixture",
            url: "https://first.example.test/one",
            fields: [
              { ref: 2, key: "name", value: "Fixture Name" },
              { ref: 3, key: "organization", value: "Fixture Co" },
            ],
          };
        return { filled: 1 };
      }
      if (command === "browser_control") {
        calls.push(args.request);
        return null;
      }
      if (command === "inbox_action") return [];
      if (
        command === "media_list" ||
        command === "artifact_library" ||
        command === "workspace_query"
      )
        return [];
      return null;
    },
  };
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  const w = view.doc.defaultView;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 220,
    y: 180,
    left: 220,
    top: 180,
    right: 800,
    bottom: 550,
    width: 580,
    height: 370,
  });
  await view.click("Browser");
  await view.field("Website address", "https://first.example.test/one");
  await view.click("New tab");
  await view.find(() => calls.some((x) => x.kind === "show"), "native tab");
  const first = calls.find((x) => x.kind === "show");
  assert.equal(first.org, "personal");
  assert.equal(first.url, "https://first.example.test/one");
  for (const [label, kind] of [
    ["Back", "back"],
    ["Forward", "forward"],
    ["Reload", "reload"],
  ]) {
    await view.click(label);
    assert.equal(calls.at(-1).kind, kind);
    assert.equal(calls.at(-1).tab, first.tab);
  }
  await view.click("Open site in paired Chrome");
  assert.equal(calls.at(-1).organizationId, "personal");
  assert.equal(calls.at(-1).url, "https://first.example.test/");
  await view.click("Review this tab's actions");
  await view.find(() => view.doc.body.textContent.includes("Page title"), "approved tab review");
  await view.click("Scroll page down");
  assert.equal(calls.at(-1).started, 105);
  await view.field("Text for empty search field", "fixture query");
  await view.click("Fill page search");
  assert.equal(calls.at(-1).text, "fixture query");
  await view.click("Show details");
  await view.click("Choose attachment on page");
  await view.click("Review this tab's actions");
  await view.click("Review publication");
  assert.equal(calls.filter((c) => c.kind === "publish").length, 0);
  await view.click("Confirm publishing selected files");
  assert.equal(calls.filter((c) => c.kind === "publish").length, 1);
  await view.click("View publication receipts");
  await view.find(() => view.doc.body.textContent.includes("dispatched"), "durable receipt");
  await view.click("Browser procedure skills");
  await view.field("Skill project", "project");
  await view.field("Browser skill name", "report");
  await view.click("Save reviewed steps as skill");
  await view.click("Review skill · Report");
  assert.ok(skill.includes("t2e-browser"));
  assert.ok(!skill.includes("fixture query"));
  assert.ok(skill.includes("chooseFile"));
  await view.click("Conversation Chrome groups");
  await view.field("Conversation for tab group", "conversation");
  await view.click("Open new tab in conversation group");
  assert.equal(calls.at(-1).threadId, "conversation");
  await view.click("Review saved login");
  await view.field("Saved account", "account");
  assert.equal(calls.filter((x) => x.login && x.kind === "fill").length, 0);
  await view.click("Fill login without submitting");
  assert.deepEqual(calls.at(-1), { kind: "fill", login: true, org: "personal", tab: first.tab });
  await view.click("Review contact fields");
  await view.find(() => view.doc.body.textContent.includes("Fixture Name"), "field review");
  assert.equal(calls.filter((c) => c.form && c.kind === "fill").length, 0);
  const ref = view.doc.querySelector('input[type="checkbox"][value="2"]');
  assert.ok(ref);
  ref.click();
  await view.click("Fill selected fields");
  assert.deepEqual(Array.from(calls.find((c) => c.form && c.kind === "fill").refs), [2]);
  await view.field("Browser organization", "org2");
  await view.find(() => calls.at(-1)?.kind === "hide", "hide on organization switch");
  await view.field("Website address", "https://second.example.test/");
  await view.click("New tab");
  await view.find(() => calls.some((x) => x.kind === "show" && x.org === "org2"), "second org");
  const second = calls.find((x) => x.kind === "show" && x.org === "org2");
  assert.notEqual(second.tab, first.tab);
  await view.click("Settings");
  await view.find(() => calls.at(-1)?.kind === "hide", "hide on exit");
});
