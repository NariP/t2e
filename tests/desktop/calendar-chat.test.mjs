import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("F08-11 agent chat lists, creates, reads, conditionally updates and deletes a scoped calendar event", async (t) => {
  const h = await makeWorkspaceHost(t);
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  await h.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [{ id: "personal", name: "Personal", color: "#456789" }],
      accounts: [
        {
          id: "account",
          scope: ["personal"],
          owner: "personal",
          service: "calendar",
          label: "Calendar account",
        },
      ],
      defaults: [],
    },
  });
  await v.click("Library");
  await v.click("Connect Google Calendar");
  await v.click("Register artifact");
  await v.click("Connector credentials");
  await v.field("Allow service credentials for this origin", "calendar");
  await v.click("Save credential binding");
  await v.button("Connector credentials");
  await v.click("Workspace");
  await v.click("New conversation");
  await v.field("Name", "Calendar agent");
  await v.click("Save");
  async function ask(action, data) {
    await v.field("Message", `캘린더 일정 ${action} | ${JSON.stringify(data)}`);
    await v.click("Send");
  }
  const reads = async () =>
    JSON.parse(
      `[${(await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8")).trim().split("\n").join(",")}]`,
    );
  await ask("목록", {
    calendarId: "primary",
    timeMin: "2026-12-09T00:00:00Z",
    timeMax: "2026-12-10T00:00:00Z",
  });
  await v.find(() => v.doc.body.textContent.includes("Team review"), "agent list reply");
  await v.field("Message", "내 캘린더에 워크숍 일정 잡아줘");
  await v.click("Send");
  await v.click("Review calendar proposal");
  const composer = await v.find(
    () =>
      Array.from(v.doc.querySelectorAll("textarea")).find((e) =>
        e.value.startsWith("calendar event create"),
      ),
    "proposed event details",
  );
  assert.ok(composer.value.includes("Workshop"));
  assert.equal((await reads()).length, 1);
  await v.click("Send");
  await v.button("Approve action");
  assert.equal((await reads()).length, 1);
  await v.click("Approve action");
  await ask("조회", { calendarId: "primary", eventId: "event" });
  await v.find(
    () => h.calls.filter((c) => c.command === "run_artifact_action").length === 3,
    "event fetched",
  );
  await ask("수정", {
    calendarId: "primary",
    eventId: "event",
    etag: '"fixture-version"',
    summary: "Updated plan",
  });
  await v.click("Approve action");
  await ask("삭제", { calendarId: "primary", eventId: "event", etag: '"fixture-version"' });
  await v.click("Approve action");
  await v.find(() => v.doc.body.textContent.includes('"deleted": true'), "deletion receipt");
  const sent = await reads();
  assert.deepEqual(
    sent.map((r) => r.method),
    ["GET", "POST", "GET", "PATCH", "DELETE"],
  );
  assert.ok(sent.every((r) => r.account === "account"));
  assert.equal(sent[3].etag, '"fixture-version"');
  assert.equal(sent[4].etag, '"fixture-version"');
  const create = h.calls.find(
    (c) => c.command === "run_artifact_action" && c.args.call.action === "create",
  );
  await assert.rejects(h.invoke(create.command, create.args), /already attempted/);
  assert.equal((await reads()).length, 5);
});
