import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";
test("organization-scoped Gemini editor reviews external input, applies optional editing rules and excludes thought parts or truncated results", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-polish-"));
  const own = cleanupProfile(t, root);
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const backend = own(host(buildFixtureBinary("maintenance-fixture"), root));
  const invoke = backend.invoke;
  const load = async (p) => JSON.parse(await readFile(p, "utf8"));
  const install = async (bundle, context) =>
    invoke("artifact_library", {
      request: {
        op: "install",
        context,
        origin: `local:fixture/${bundle.manifest.packageId}`,
        bundle,
      },
    });
  const manifest = await load("addons/text-editor/artifact.json");
  const doc = await load("addons/text-editor/panels/edit.json");
  await install({ manifest, files: { "panels/edit.json": doc } }, null);
  const service = await load("integrations/gemini-polish/artifact.json");
  const conn = await install({ manifest: service, files: {} }, { organization: "personal" });
  const id = crypto.randomUUID();
  await invoke("store_key", { id, value: "synthetic-gemini-token" });
  await invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [{ id: "personal", name: "Personal", color: "#334455" }],
      current: "personal",
      defaults: [],
      accounts: [
        { id, label: "Editing key", service: "gemini", owner: "personal", scope: ["personal"] },
      ],
      connectorBindings: [
        {
          connectorId: conn.id,
          organization: "personal",
          origin: service.baseUrl,
          service: "gemini",
          keyId: id,
        },
      ],
    },
  });
  const ui = mountDesktop(await buildDesktop(), backend);
  t.after(ui.close);
  await ui.click("Text editor");
  await ui.field("Original text", "수요일 오후에 글을 검토합니다.");
  await ui.click("Review edit");
  await ui.click("Cancel edit");
  assert.equal(backend.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  ui.doc.querySelector('input[type="checkbox"][name="humanize"]').click();
  await ui.click("Review edit");
  await ui.find(() => ui.doc.body.textContent.includes("Editing key"), "explicit source account");
  await ui.click("Send to Gemini");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("textarea")].some(
        (v) => v.value === "수요일 오후에 글을 살펴봅니다.",
      ),
    "editable final response",
  );
  assert.ok(!ui.doc.body.textContent.includes("internal fixture part"));
  const entry = JSON.parse(await readFile(join(root, "polish-request.json"), "utf8"));
  assert.equal(entry.text, "수요일 오후에 글을 검토합니다.");
  assert.ok(entry.humanize);
  assert.equal(entry.method, "POST");
  await ui.field("Edited text", "수요일 오후에 초안을 봅니다.");
  await ui.click("Close panel");
  await ui.click("Text editor");
  await ui.find(
    () => [...ui.doc.querySelectorAll("textarea")].some((v) => v.value.includes("초안을 봅니다")),
    "draft on return",
  );
  await ui.field("Original text", "fixture truncated");
  await ui.click("Review edit");
  await ui.click("Send to Gemini");
  await ui.find(
    () => ui.doc.querySelector('[role="alert"]')?.textContent.includes("incomplete"),
    "incomplete response rejected",
  );
});
