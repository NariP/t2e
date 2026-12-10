import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";
test("a saved organization API key checks the generation service with one read and no paid submission", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "creative-health-"));
  const own = cleanupProfile(t, root);
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const backend = own(host(buildFixtureBinary("maintenance-fixture"), root));
  const read = async (p) => JSON.parse(await readFile(p, "utf8"));
  await backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:creative",
      context: null,
      bundle: {
        manifest: await read("addons/creative-studio/artifact.json"),
        files: {
          "panels/materials.json": await read("addons/creative-studio/panels/materials.json"),
        },
      },
    },
  });
  const ui = mountDesktop(await buildDesktop(), backend);
  t.after(ui.close);
  await ui.click("Organizations");
  await ui.field("Working organization", "personal");
  await ui.click("Add API key");
  await ui.field("Account name", "Testing music");
  await ui.field("Service", "mureka");
  await ui.field("Owner", "personal");
  await ui.field("Secret value", "synthetic-read-token");
  await ui.click("Save account");
  await ui.find(
    () => ui.doc.body.textContent.includes("Testing music · mureka"),
    "account metadata",
  );
  await ui.click("Creative studio");
  await ui.click("Add generation connectors");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.textContent === "Mureka music"),
    "registered services",
  );
  const list = await backend.invoke("artifact_library", {
    request: { op: "list", context: { organization: "personal" } },
  });
  const source = list.find((v) => v.bundle.manifest.name === "Mureka music");
  assert.ok(source);
  await ui.field("Generation service", source.id);
  await ui.click("Connector credentials");
  await ui.field("Allow service credentials for this origin", "mureka");
  const account = (
    await backend.invoke("read_profile_section", { section: "organizations" })
  ).accounts.find((a) => a.label === "Testing music");
  await ui.field("Account for this connector", account.id);
  await ui.click("Save credential binding");
  await ui.button("Connector credentials");
  await ui.click("Check generation connection");
  await ui.find(
    () => ui.doc.body.textContent.includes("Verified · Testing music"),
    "verified saved account",
  );
  const receipt = JSON.parse(await readFile(join(root, "creative-health.json"), "utf8"));
  assert.deepEqual(receipt, {
    method: "GET",
    host: "api.mureka.ai",
    path: "/v1/account/billing",
    credential: true,
  });
  await assert.rejects(readFile(join(root, "generation-requests.jsonl")), { code: "ENOENT" });
});
