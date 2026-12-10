import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("journal at the workspace entrance saves completion proof, filters the week and follows the original saved message", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Journal and tasks");
  await view.click("New entry");
  await view.field("Entry organization", "personal");
  await view.field("Title", "Review invoice");
  await view.field("Tag", "travel");
  await view.field("Details", "Use April ledger");
  await view.click("Save entry");
  await view.click("Mark complete");
  await view.field("Completion evidence", "receipt #17");
  await view.click("Save completion");
  await view.find(() => view.doc.body.textContent.includes("receipt #17"), "evidence");
  await view.field("Period", "week");
  await view.field("Filter by tag", "unmatched");
  await view.find(() => !view.doc.body.textContent.includes("Review invoice"), "tag exclusion");
  await view.field("Filter by tag", "travel");
  await view.find(() => view.doc.body.textContent.includes("Review invoice"), "tag inclusion");
  await view.field("Organization", "personal");
  await view.click("New conversation");
  await view.field("Name", "Source");
  await view.click("Save");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "composer");
  await view.field("Message", "Keep this note");
  await view.click("Send");
  await view.click("Save to journal");
  await view.click("Journal and tasks");
  await view.click("Original message");
  await view.find(
    () =>
      view.doc
        .querySelector('article[aria-current="location"]')
        ?.textContent.includes("Keep this note"),
    "original message in thread",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});
