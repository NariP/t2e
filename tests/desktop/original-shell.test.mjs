import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { cleanup, makeWorkspaceHost } from "./fixture-host.mjs";

test("the installed renderer opens Today on an empty profile with its rail and composer", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), backend, { events: true });
  cleanup(t, view.close);
  for (const name of ["오늘", "프로젝트", "봇", "알림함"]) await view.button(name);
  await view.find(
    () => view.doc.body.textContent.includes("프로젝트를 연결해 주세요"),
    "empty Today prompt",
  );
  await view.find(() => view.doc.querySelector("textarea"), "composer");
  const commands = new Set(backend.calls.map((call) => call.command));
  for (const command of ["read_profile_section", "workspace_query"])
    assert.ok(commands.has(command), command);
});
