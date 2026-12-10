import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";

test("desktop inbox syncs through a scoped connector and confirms at most one reply", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "inbox-dom-"));
  const own = cleanupProfile(t, profile);
  await writeFile(join(profile, "fixture-marker"), "synthetic");
  const native = own(host(buildFixtureBinary("maintenance-fixture"), profile));
  const item = await native.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: randomUUID(),
      context: { organization: "personal" },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "fixture.notifications",
          name: "Support notices",
          version: "1.0.0",
          kind: "connector",
          baseUrl: "https://fixture.example",
          actions: [
            {
              id: "history",
              title: "Get notifications",
              operation: "read",
              path: "/notifications",
            },
            { id: "reply", title: "Post reply", operation: "create", path: "/reply" },
          ],
        },
        files: {},
      },
    },
  });
  const ui = mountDesktop(await buildDesktop(), native);
  t.after(ui.close);
  await ui.click("Inbox");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "personal organization available",
  );
  await ui.field("Inbox organization", "personal");
  await ui.click("Manage sources");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === item.id),
    "scoped connector choice",
  );
  await ui.field("Connector", item.id);
  await ui.click("Register source");
  await ui.click("Sync · Support notices");
  await ui.find(
    () => [...ui.doc.querySelectorAll("h2")].some((h) => h.textContent === "Needs reply"),
    "classification",
  );
  await ui.click("Sync · Support notices");
  await ui.find(
    () =>
      ui.doc.querySelectorAll('section[aria-label="Needs reply"] [data-slot="card"]').length === 1,
    "deduped notice",
  );
  await ui.click("Workspace");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("section")].some(
        (s) =>
          s.getAttribute("aria-label")?.includes("Unread notifications") &&
          s.textContent.includes("Release review") &&
          s.textContent.includes("Needs reply · 1"),
      ),
    "Today unread cards",
  );
  await ui.field("Organization", "personal");
  await ui.click("New conversation");
  await ui.field("Name", "Inbox rules");
  await ui.click("Save");
  await ui.find(() => ui.doc.querySelector("textarea:not(:disabled)"), "ready chat");
  await ui.field("Message", "mark notifications about hiring as important");
  await ui.click("Send");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Saved notification rule · hiring"),
      ),
    "chat rule persisted",
  );
  await ui.click("Inbox");
  await ui.click("Reply");
  await ui.field("Reply text", "Looks ready");
  await ui.click("Review reply");
  await ui.button("Confirm and send");
  await ui.click("Cancel");
  assert.equal(native.calls.filter((c) => c.command === "inbox_reply").length, 0);
  await ui.click("Reply");
  await ui.field("Reply text", "Looks ready");
  await ui.click("Review reply");
  await ui.click("Confirm and send");
  await ui.find(() => ui.doc.body.textContent.includes("Reply status · sent"), "sent reply");
  await ui.click("Create task");
  await ui.find(() => ui.doc.body.textContent.includes("Added to tasks"), "linked todo");
  await ui.click("Notification rules");
  await ui.field("Match field", "place");
  await ui.field("Match text", "Engineering");
  await ui.field("Classification", "hide");
  await ui.click("Save rule");
  await ui.find(
    () => !ui.doc.querySelector('section[aria-label="Needs reply"]'),
    "hide matching channel",
  );
  const box = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("label")]
        .find((l) => l.textContent.includes("Include hidden"))
        ?.querySelector("input"),
    "include hidden",
  );
  box.click();
  await ui.find(
    () => ui.doc.querySelector('section[aria-label="Hidden by rule"]'),
    "hidden classification",
  );
  assert.equal(native.calls.filter((c) => c.command === "inbox_reply").length, 1);
  const source = (
    await native.invoke("inbox_action", { request: { kind: "sources", organization: "personal" } })
  )[0];
  await assert.rejects(
    native.invoke("inbox_sync", { organization: "other", id: source.id }),
    /unavailable/iu,
  );
  await ui.field("Search notifications", "missing-string");
  await ui.find(
    () => ui.doc.body.textContent.includes("No matching notifications"),
    "empty search",
  );
});
