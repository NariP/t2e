import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";
const bundle = async () => ({
  manifest: JSON.parse(await readFile("addons/desktop-pet/artifact.json", "utf8")),
  files: {
    "panels/pet.json": JSON.parse(await readFile("addons/desktop-pet/panels/pet.json", "utf8")),
  },
});
test("optional pet responds to real pending tasks, privacy changes, drag, and opens the reviewed conversation", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  const main = mountDesktop(code, backend, { events: true });
  t.after(main.close);
  await main.button("Codex");
  assert.ok(![...main.doc.querySelectorAll("button")].some((b) => b.textContent === "Pet"));
  await backend.invoke("artifact_library", {
    request: { op: "install", origin: "local:verified-pet", context: null, bundle: await bundle() },
  });
  main.doc.defaultView.dispatchEvent(new main.doc.defaultView.Event("t2e:addons"));
  await main.click("Pet");
  await main.click("Show pet window");
  await main.button("Hide pet window");
  const create = (request) => backend.invoke("workspace_mutate", { request });
  const bot = (await create({ kind: "newBot", org: "personal", name: "Assistant" })).id;
  const thread = (await create({ kind: "newThread", space: bot, title: "Review the draft" })).id;
  await backend.invoke("workspace_run", {
    request: { id: thread, request: "fixture-approval", text: "Fixture approval request" },
    options: { runner: "codex", model: "", effort: null },
  });
  const pending = await backend.invoke("workspace_query", {
    request: { kind: "pendingDecisions", org: "personal", thread },
  });
  assert.equal(pending[0].kind, "approval");
  const pet = mountDesktop(code, backend, { events: true, path: "/?pet=1" });
  t.after(pet.close);
  await pet.button("Review needed · Review the draft");
  const drag = pet.doc.querySelector('[aria-label="Drag pet"]');
  drag.dispatchEvent(
    new pet.doc.defaultView.MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  await pet.find(() => backend.calls.some((c) => c.command === "pet_drag"), "native drag");
  await pet.click("Review needed · Review the draft");
  await pet.find(
    () => backend.calls.some((c) => c.command === "pet_open" && c.args.thread === thread),
    "open requested",
  );
  main.emit("t2e:pet-open", await backend.invoke("pet_open", { thread }));
  await main.find(
    () =>
      main.doc.querySelector("textarea") && main.doc.body.textContent.includes("Review the draft"),
    "original thread selected",
  );
  await backend.invoke("write_profile_section", {
    section: "preferences",
    value: { privacy: { enabled: true, organizations: [], bots: [bot] } },
  });
  pet.emit("t2e:jobs");
  await pet.find(() => !pet.doc.querySelector(".pet-bubble"), "hidden bot removed");
  await assert.rejects(backend.invoke("pet_open", { thread }), /visible/);
  await main.click("Hide pet window");
  await main.button("Show pet window");
});
