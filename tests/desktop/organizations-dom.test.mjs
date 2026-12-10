import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";

function profile() {
  const sections = new Map([
    ["onboarding", { runner: "codex", language: "en", guideFinished: true, chrome: {} }],
  ]);
  const calls = [];
  const messages = [];
  const unexpected = [];
  return {
    calls,
    sections,
    unexpected,
    async invoke(cmd, args = {}) {
      calls.push({ cmd, args: structuredClone(args) });
      if (cmd === "release_status" || cmd === "storage_notice" || cmd === "store_key") return null;
      if (cmd === "media_list" || (cmd === "artifact_library" && args.request?.op === "list"))
        return [];
      if (cmd === "read_profile_section")
        return structuredClone(sections.get(args.section) ?? null);
      if (cmd === "write_profile_section") {
        sections.set(args.section, structuredClone(args.value));
        return null;
      }
      if (cmd === "routines_control" && args.action?.kind === "list") return [];
      if (cmd === "media_selection" && args.thread && !args.item) return [];
      if (cmd === "today_overview") return { projects: 0, waiting: 0, running: 0, cards: [] };
      const r = args.request;
      if (cmd === "inbox_action" && r.kind === "calendarAgenda")
        return { events: [], unavailable: [] };
      if (cmd === "inbox_action" && r.kind === "summary") return [];
      if (cmd === "workspace_query") {
        if (r.kind === "messageFeed")
          return {
            cursor: { message: messages.at(-1)?.id ?? 0, edit: 0 },
            messages: messages.filter((m) => m.id > (r.cursor?.message ?? 0)),
            more: false,
          };
        if (["projects", "bots", "pendingDecisions"].includes(r.kind)) return [];
        if (r.kind === "thread") return { draft: "", permission: "risky" };
        if (r.kind === "threads") return [{ id: "thread", title: "Daily" }];
        if (r.kind === "messages") return messages.slice();
      }
      if (cmd === "workspace_mutate") {
        if (r.kind === "draft") return null;
        if (r.kind === "localExchange") {
          messages.push(
            { id: messages.length + 1, role: "user", text: r.text, rating: "", feedback: "" },
            {
              id: messages.length + 2,
              role: "assistant",
              text: r.answer,
              rating: "",
              feedback: "",
            },
          );
          return null;
        }
      }
      unexpected.push([cmd, r?.kind]);
      throw new Error(`Unexpected host command: ${cmd} ${r?.kind ?? ""}`);
    },
  };
}

test("organization chat and settings agree after re-opening, secure input goes only to vault", async (t) => {
  const code = await buildDesktop();
  const host = profile();
  const view = mountDesktop(code, host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("Daily");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "ready conversation");
  await view.field("Message", "create organization Studio");
  await view.click("Send");
  await view.find(
    () => [...view.doc.querySelectorAll("article")].some((a) => a.textContent.includes("Studio")),
    "organization reply",
  );
  await view.click("Organizations");
  await view.button("Edit Studio");
  const studio = host.sections.get("organizations").organizations.find((o) => o.name === "Studio");
  await view.field("Working organization", studio.id);
  await view.find(
    () => host.sections.get("organizations").current === studio.id,
    "active organization",
  );
  await view.click("Workspace");
  await view.click("Daily");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "ready conversation");
  await view.field("Message", "/key synthetic-pasted-secret");
  await view.click("Send");
  await view.field("Account name", "Mail writer");
  await view.field("Service", "Mail");
  await view.field("Secret value", "synthetic-vault-value");
  await view.click("Save account");
  await view.find(() => host.sections.get("organizations").accounts.length === 1, "account saved");
  assert.equal(host.calls.filter((c) => c.cmd === "store_key").length, 1);
  assert.equal(host.calls.find((c) => c.cmd === "store_key").args.value, "synthetic-vault-value");
  assert.equal(
    JSON.stringify(host.calls.filter((c) => c.cmd !== "store_key")).includes(
      "synthetic-vault-value",
    ),
    false,
  );
  assert.equal(JSON.stringify(host.calls).includes("synthetic-pasted-secret"), false);
  assert.equal(host.calls.filter((c) => c.cmd === "workspace_run").length, 0);
  const next = mountDesktop(code, host);
  t.after(() => next.close());
  await next.click("Organizations");
  await next.button("Edit Mail writer");
  await next.click("Archive");
  await next.find(
    () => !next.doc.body.textContent.includes("Mail writer"),
    "archived account removed from active list",
  );
  assert.equal(host.sections.get("organizations").accounts[0].archived, true);
  assert.deepEqual(host.unexpected, []);
});

test("actual settings and chat share model, theme and privacy across routes and restarts", async (t) => {
  const code = await buildDesktop();
  const host = profile();
  host.sections.set("organizations", {
    organizations: [
      { id: "personal", name: "Personal", color: "#112233" },
      { id: "s", name: "Studio", color: "#334455" },
    ],
    accounts: [],
    defaults: [],
    current: null,
  });
  const view = mountDesktop(code, host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("Daily");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "ready conversation");
  await view.field("Message", "dark mode");
  await view.click("Send");
  await view.find(() => view.doc.documentElement.dataset.theme === "dark", "theme applied");
  await view.click("Settings");
  await view.find(() => view.doc.querySelector("select")?.value === "dark", "theme selection");
  await view.field("Task grade", "design");
  await view.field("Grade runner", "codex");
  await view.field("Grade model", "design-only");
  await view.field("Grade effort", "high");
  await view.click("Save grade");
  await view.find(
    () => host.sections.get("preferences")?.tiers?.design?.codex?.model === "design-only",
    "model grade persisted",
  );
  const hide = await view.find(
    () => [...view.doc.querySelectorAll("fieldset label")].find((l) => l.textContent === "Studio"),
    "organization privacy checkbox",
  );
  hide.querySelector("input").click();
  await view.find(
    () => host.sections.get("preferences").privacy.organizations.includes("s"),
    "hide selection",
  );
  view.doc.defaultView.dispatchEvent(
    new view.doc.defaultView.KeyboardEvent("keydown", {
      key: "H",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
  await view.find(() => host.sections.get("preferences").privacy.enabled, "hide shortcut");
  await view.click("Organizations");
  await view.button("Edit Personal");
  assert.equal(view.doc.body.textContent.includes("Studio"), false);
  assert.equal(host.sections.get("organizations").organizations.length, 2);
  const next = mountDesktop(code, host);
  t.after(() => next.close());
  await next.click("Organizations");
  await next.button("Edit Personal");
  assert.equal(next.doc.body.textContent.includes("Studio"), false);
  next.doc.defaultView.dispatchEvent(
    new next.doc.defaultView.KeyboardEvent("keydown", {
      key: "H",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
  await next.button("Edit Studio");
  assert.deepEqual(host.unexpected, []);
});

test("diagnostic settings record a routed render only while measurement is active", async (t) => {
  const host = profile();
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Settings");
  const toggle = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")]
        .find((l) => l.textContent.trim() === "Measure UI stalls")
        ?.querySelector("input"),
    "diagnostic toggle",
  );
  toggle.click();
  await view.button("Refresh render timings");
  await view.click("Organizations");
  await view.button("New organization");
  await view.click("Settings");
  await view.click("Refresh render timings");
  await view.find(
    () =>
      view.doc
        .querySelector("ul[aria-label='Render timings']")
        ?.textContent.includes("organizations"),
    "committed route measurement",
  );
});
