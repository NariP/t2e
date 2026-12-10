import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

let bundle;
function fixture() {
  const values = new Map();
  const calls = [];
  const unexpected = [];
  const actions = {
    read_profile_section: ({ section }) => structuredClone(values.get(section) ?? null),
    write_profile_section: ({ section, value }) => values.set(section, structuredClone(value)),
    release_status: () => null,
    artifact_library: ({ request }) => {
      assert.equal(request.op, "list");
      return [];
    },
    onboarding_connect: () => null,
    onboarding_candidates: () => [{ id: "Profile 1", name: "Work" }],
    chrome_pair_start: () => ({ code: "123456", expiresInSeconds: 300, packagePath: "/fixture" }),
    chrome_pair_status: () => "paired",
    migration_preview: () => ({
      ticket: "test-ticket",
      organizations: ["hobby"],
      counts: { project: 1, session: 1, message: 2 },
      deferred: ["app-journal.json"],
      attachedMessages: 1,
    }),
    migration_apply: ({ ticket, organizations }) => {
      assert.equal(ticket, "test-ticket");
      assert.deepEqual({ ...organizations }, { hobby: "personal" });
      return { project: 1, session: 1, message: 2 };
    },
    migration_cancel: () => null,
    workspace_query: () => [],
    today_overview: ({ organization }) => {
      assert.equal(organization === null || organization === "personal", true);
      return { projects: 0, waiting: 0, running: 0, cards: [] };
    },
    inbox_action: ({ request }) => {
      if (request.kind === "summary" && request.organization === "personal") return [];
      if (
        request.kind === "calendarAgenda" &&
        Array.isArray(request.organizations) &&
        request.organizations.length === 1 &&
        request.organizations[0] === "personal"
      ) {
        return { events: [], unavailable: [] };
      }
      unexpected.push(`inbox_action.${request.kind}`);
      throw new Error("Expected a read of the personal inbox summary or calendar snapshot");
    },
    storage_notice: () => null,
  };
  return {
    values,
    calls,
    actions,
    unexpected,
    async invoke(cmd, args) {
      calls.push(cmd);
      if (!actions[cmd]) {
        unexpected.push(cmd);
        throw new Error(`Unexpected command ${cmd}`);
      }
      return actions[cmd](args);
    },
  };
}
async function setup(profile) {
  bundle ??= buildDesktop();
  return mountDesktop(await bundle, profile);
}
async function text(ui, value) {
  return ui.find(() => ui.doc.body.textContent.includes(value), value);
}
test("desktop profile A signs in, defers setup, pairs only the selected Chrome profile and survives reopen; B stays clean", async () => {
  const a = fixture();
  let ui = await setup(a);
  try {
    await ui.button("Codex");
    assert.equal(ui.doc.documentElement.lang, "en");
    assert.equal(a.calls.includes("onboarding_connect"), false);
    const noKorean = () =>
      ![...ui.doc.querySelectorAll("button")].some((b) => b.textContent === "한국어");
    assert.equal(noKorean(), true);
    a.actions.onboarding_connect = () => {
      throw new Error("Fixture sign-in cancelled");
    };
    await ui.click("Codex");
    await text(ui, "Fixture sign-in cancelled");
    assert.equal(noKorean(), true);
    a.actions.onboarding_connect = () => null;
    await ui.click("Codex");
    await ui.click("한국어");
    await text(ui, "연결된 Chrome 프로필이 없어요.");
    assert.equal(ui.doc.documentElement.lang, "ko");
    await ui.click("나중에 연결");
    await text(ui, "가이드를 마쳤어요.");
    await ui.click("브라우저");
    await ui.find(
      () => [...ui.doc.querySelectorAll("main h2")].some((h) => h.textContent === "Chrome 프로필"),
      "browser view",
    );
    await ui.click("Chrome 프로필 연결");
    await ui.button("Work");
    await ui.click("취소");
    assert.equal(a.calls.includes("chrome_pair_start"), false);
    await ui.click("연결");
    await ui.field("메시지", "크롬 프로필 연결해줘");
    await ui.click("보내기");
    await ui.click("Work");
    await text(ui, "123456");
    assert.deepEqual(a.values.get("onboarding").chrome, {});
    await ui.click("연결 확인");
    await text(ui, "가이드를 마쳤어요.");
    assert.equal(a.calls.filter((c) => c === "chrome_pair_start").length, 1);
    assert.equal(a.calls.includes("migration_preview"), false);
  } finally {
    ui.close();
  }
  ui = await setup(a);
  try {
    await ui.click("브라우저");
    await text(ui, "Work");
    assert.equal(a.values.get("onboarding").chrome.personal.length, 1);
  } finally {
    ui.close();
  }
  const b = fixture();
  ui = await setup(b);
  try {
    await ui.button("Codex");
    assert.equal(ui.doc.documentElement.lang, "en");
    assert.equal(b.values.has("onboarding"), false);
    assert.equal(b.calls.includes("onboarding_candidates"), false);
    assert.equal(b.calls.includes("inbox_action"), false);
  } finally {
    ui.close();
  }
  assert.deepEqual([...a.unexpected, ...b.unexpected], []);
});
test("desktop backup import requires an explicit preview and confirmation", async () => {
  const profile = fixture();
  const ui = await setup(profile);
  try {
    await ui.click("Codex");
    await ui.click("English");
    assert.equal(profile.calls.includes("migration_preview"), false);
    await ui.click("Import a backup");
    await text(ui, "app-journal.json");
    assert.equal(profile.calls.includes("migration_apply"), false);
    await ui.click("Cancel");
    await ui.click("Import a backup");
    await ui.click("Copy workspace data");
    await text(ui, "New items copied");
    assert.equal(profile.calls.filter((c) => c === "migration_cancel").length, 1);
    assert.equal(profile.calls.filter((c) => c === "migration_apply").length, 1);
  } finally {
    ui.close();
  }
  assert.deepEqual(profile.unexpected, []);
});

test("AC-32 connected chat creates an organization and its Git default persists in settings and a fresh workspace conversation", async (t) => {
  const profile = await makeWorkspaceHost(t);
  let ui = await setup(profile);
  const author = "Alex <alex@example.test>";
  async function send(message) {
    const previous = profile.calls.length;
    await ui.field("Message", message);
    await ui.click("Send");
    await ui.find(
      () =>
        profile.calls.slice(previous).some(({ command }) => command === "write_profile_section"),
      message,
    );
    await ui.find(
      () =>
        !ui.doc.querySelector("main form button")?.textContent.includes("Working") &&
        !ui.doc.body.textContent.includes("Working…"),
      "reply",
    );
  }
  try {
    await ui.click("Codex");
    await ui.click("English");
    await ui.click("Maybe later");
    await text(ui, "Setup complete.");
    await ui.click("Workspace");
    await ui.click("New conversation");
    await ui.field("Name", "Set up Studio");
    await ui.click("Save");
    await send("create organization Studio");
    await send("switch to Studio");
    await ui.click("New conversation");
    await ui.field("Name", "Studio settings");
    await ui.click("Save");
    await send(`add Git author ${author}`);
    await send("set default Git author Alex");
    await ui.click("Organizations");
    await ui.find(
      () =>
        [...ui.doc.querySelectorAll("label")].some(
          (label) =>
            label.firstChild?.textContent.trim() === "Default Git author" &&
            label.querySelector("select")?.selectedOptions[0]?.textContent.includes("Alex"),
        ),
      "default author selected",
    );
  } finally {
    ui.close();
  }
  ui = await setup(profile);
  try {
    await ui.click("Workspace");
    await ui.click("New conversation");
    await ui.field("Name", "Verify the Studio author");
    await ui.click("Save");
    await text(ui, "Verify the Studio author");
    await ui.field("Message", "show default Git author");
    await ui.click("Send");
    await ui.find(
      () => [...ui.doc.querySelectorAll("article")].some((a) => a.textContent.includes(author)),
      "saved author reply in a new workspace chat",
    );
    const thread = profile.calls.findLast((c) => c.args.request?.kind === "messageFeed").args
      .request.id;
    const messages = await profile.invoke("workspace_query", {
      request: { kind: "messages", id: thread },
    });
    assert.ok(messages.some((m) => m.role === "assistant" && m.text.includes(author)));
    assert.equal(profile.calls.filter((c) => c.command === "onboarding_connect").length, 1);
    assert.equal(profile.calls.filter((c) => c.command === "workspace_run").length, 0);
  } finally {
    ui.close();
  }
});
