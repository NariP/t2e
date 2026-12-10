import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("compact preserves the transcript and resume opens the selected organization's saved conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  const invoke = (kind, rest) => host.invoke("workspace_mutate", { request: { kind, ...rest } });
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
      current: "personal",
      accounts: [],
      defaults: [],
    },
  });
  const first = await invoke("newThread", { space: "today:personal", title: "Planning" });
  const other = await invoke("newThread", { space: "today:personal", title: "Friday tasks" });
  await invoke("newThread", { space: "today:elsewhere", title: "Separate company" });
  await invoke("localExchange", { id: first.id, text: "Earlier question", answer: "Saved answer" });
  await invoke("draft", { id: other.id, text: "pick up here" });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Planning");
  await view.field("Message", "/compact");
  await view.click("Send");
  await view.find(() => view.doc.body.textContent.includes("Local runner response"), "summary");
  assert.ok(view.doc.body.textContent.includes("Saved answer"));
  await view.field("Message", "/resume");
  await view.click("Send");
  const choices = await view.find(
    () => view.doc.querySelector('[aria-label="Resume conversation"]'),
    "resume picker",
  );
  const button = await view.find(
    () =>
      [...choices.querySelectorAll("button")].find((b) => b.textContent.includes("Friday tasks")),
    "organization conversation choices",
  );
  assert.ok(!choices.textContent.includes("Separate company"));
  button.click();
  await view.find(
    () => view.doc.querySelector("textarea")?.value === "pick up here",
    "restored original draft",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});

test("Enter sends once; Shift+Enter keeps editing; ratings, clipboard and saved-conversation search work from the desktop", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  for (const title of ["Morning notes", "Different topic"])
    await host.invoke("workspace_mutate", {
      request: { kind: "newThread", space: "today", title },
    });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Morning notes");
  const editable = await view.find(
    () => view.doc.querySelector("textarea:not(:disabled)"),
    "editor",
  );
  await view.field("Message", "Two lines\ncontinued");
  const events = view.doc.defaultView;
  editable.dispatchEvent(
    new events.KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
  editable.dispatchEvent(
    new events.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await view.find(() => view.doc.body.textContent.includes("Local runner response"), "reply");
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
  let copied;
  Object.defineProperty(events.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text) => {
        copied = text;
      },
    },
  });
  await view.click("Copy");
  assert.equal(copied, "Local runner response");
  await view.click("Dislike");
  await view.field("Feedback (optional)", "Please give an example");
  await view.click("Save feedback");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("button")].some(
        (b) => b.textContent === "Dislike" && b.getAttribute("aria-pressed") === "true",
      ),
    "persisted rating",
  );
  const search = await view.find(
    () =>
      view.doc.querySelector('input[type="search"]') ??
      [...view.doc.querySelectorAll("input")].find((e) =>
        (e.placeholder || e.getAttribute("aria-label") || "").match(/search/i),
      ),
    "search input",
  );
  const set = Object.getOwnPropertyDescriptor(events.HTMLInputElement.prototype, "value").set;
  set.call(search, "Different");
  search.dispatchEvent(new events.Event("input", { bubbles: true }));
  await view.find(
    () =>
      [...view.doc.querySelectorAll("button")].some((b) => b.textContent === "Different topic") &&
      ![...view.doc.querySelectorAll("button")].some(
        (b) => b.textContent === "Morning notes" && !b.closest(".conversation-panes"),
      ),
    "filtered results",
  );
});
