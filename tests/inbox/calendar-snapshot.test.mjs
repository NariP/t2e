import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { calendarBundle } from "../../src/features/artifacts/author.ts";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";
test("Today and the inbox use the same scoped calendar snapshot and render it again without another service request", async (t) => {
  const h = await makeWorkspaceHost(t);
  const org = "personal";
  const item = await h.invoke("artifact_library", {
    request: {
      op: "create",
      context: { organization: org },
      requestId: crypto.randomUUID(),
      bundle: calendarBundle(),
    },
  });
  const settings = {
    current: org,
    organizations: [
      { id: org, name: "Personal", color: "#333333" },
      { id: "other", name: "Other", color: "#888888" },
    ],
    accounts: [
      {
        id: "cal",
        label: "Calendar fixture",
        owner: org,
        scope: [org],
        service: "google-calendar",
      },
    ],
    connectorBindings: [
      {
        connectorId: item.id,
        organization: org,
        origin: "https://www.googleapis.com",
        service: "google-calendar",
        keyId: "cal",
      },
    ],
    defaults: [],
  };
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  const code = await buildDesktop();
  const v = mountDesktop(code, h);
  t.after(v.close);
  await v.click("Inbox");
  await v.click("Manage sources");
  await v.field("Connector", item.id);
  await v.field("Account", "cal");
  await v.find(
    () =>
      v.doc.querySelector("select") &&
      [...v.doc.querySelectorAll("label")].find(
        (l) => l.firstChild?.textContent.trim() === "Service",
      )?.control.value === "calendar",
    "calendar source format",
  );
  await v.click("Register source");
  await v.click("Sync · Google Calendar");
  await v.find(() => v.doc.body.textContent.includes("Team review"), "selected calendar event");
  const calls = async () =>
    (await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  const first = await calls();
  assert.deepEqual(
    first.map((r) => r.method),
    ["GET", "GET"],
  );
  assert.ok(first.every((r) => r.account === "cal"));
  const [notice] = await h.invoke("inbox_action", {
    request: {
      kind: "list",
      organization: org,
      search: "",
      unread: true,
      includeHidden: false,
      offset: 0,
    },
  });
  await h.invoke("inbox_action", {
    request: { kind: "mark", organization: org, id: notice.id, action: "read" },
  });
  await v.click("Workspace");
  const agenda = await v.find(
    () => v.doc.querySelector('[aria-label="Today’s calendar"]'),
    "read schedule remains in Today",
  );
  await v.find(
    () =>
      agenda.textContent.includes("Team review") &&
      agenda.textContent.includes("All day") &&
      agenda.textContent.includes("Fixture calendar"),
    "schedule with time and calendar name",
  );
  assert.deepEqual(
    await h.invoke("inbox_action", { request: { kind: "summary", organization: "other" } }),
    [],
  );
  const reopened = mountDesktop(code, h);
  t.after(reopened.close);
  await reopened.click("Inbox");
  await reopened.find(
    () => reopened.doc.body.textContent.includes("Team review"),
    "saved inbox snapshot",
  );
  assert.deepEqual(await calls(), first);
});
