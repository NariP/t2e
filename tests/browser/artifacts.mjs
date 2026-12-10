import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function artifactJourney(page, origin) {
  const profile = await mkdtemp(join(tmpdir(), "t2e-artifact-e2e-"));
  const binary =
    process.env.T2E_ARTIFACT_FIXTURE ?? resolve("src-tauri/target/debug/examples/artifact_fixture");
  const run = (request) => {
    const result = spawnSync(binary, [profile], {
      input: JSON.stringify(request),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const response = JSON.parse(result.stdout);
    if (response.error) throw new Error(response.error);
    return response.ok;
  };
  try {
    await page.exposeBinding("artifactFixture", ({ frame }, request) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== origin)
        throw Error("Artifact calls require the local desktop frame");
      return run(request);
    });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__T2E_TEST_RESPONSES__ ??= {};
      window.__T2E_TEST_RESPONSES__.artifact_library = ({ request }) =>
        window.artifactFixture(request);
    });
    await page.goto(`${origin}/#artifacts`);
    const panel = page.getByRole("region", { name: "Artifact library" });
    await panel.getByLabel("Organization", { exact: true }).selectOption({ label: "Personal" });
    await page.locator('[data-organization="personal"]').waitFor();
    await panel.getByLabel("New artifact").selectOption("workflow");
    await panel.getByRole("button", { name: "Create definition" }).click();
    const editor = panel.getByRole("textbox", { name: "Package definition" });
    const draft = JSON.parse(await editor.inputValue());
    draft.manifest.name = "Weekly report";
    draft.manifest.steps = ["Collect totals", "Publish chart"];
    await editor.fill(JSON.stringify(draft));
    await panel.getByRole("button", { name: "Validate and preview" }).click();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    const list = () => run({ op: "list", context: { organization: "personal" } });
    assert.equal(list().length, 0);
    await panel.getByRole("button", { name: "Create definition" }).click();
    await editor.fill(JSON.stringify(draft));
    await panel.getByRole("button", { name: "Validate and preview" }).click();
    await panel.getByRole("button", { name: "Register artifact" }).click();
    await panel.getByText("Saved Weekly report.", { exact: true }).waitFor();
    assert.equal(list().length, 1);
    await panel.getByRole("button", { name: "Export", exact: true }).click();
    const file = join(profile, "studio", ".out", "workflows", "weekly-report", "artifact.json");
    await panel.getByText(join(profile, "studio", ".out", "workflows", "weekly-report")).waitFor();
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).steps, draft.manifest.steps);
    await page.reload();
    await panel.getByRole("button", { name: /Weekly report · workflow/ }).click();
    await panel.getByRole("button", { name: "Edit original" }).click();
    draft.manifest.steps = ["Updated"];
    await editor.fill(JSON.stringify(draft));
    await panel.getByRole("button", { name: "Validate and preview" }).click();
    await panel.getByRole("button", { name: "Save revision" }).click();
    await panel.getByText("Saved Weekly report.", { exact: true }).waitFor();
    assert.deepEqual(list()[0].bundle.manifest.steps, ["Updated"]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).steps, [
      "Collect totals",
      "Publish chart",
    ]);
    run({
      op: "install",
      context: null,
      origin: "local:/fixture/simulator",
      bundle: {
        manifest: {
          schemaVersion: 1,
          kind: "addon",
          packageId: "simulator",
          name: "Simulator",
          version: "1.0.0",
          panels: [{ id: "graph", title: "Adjust chart", entry: "views/chart.json" }],
        },
        files: {
          "views/chart.json": {
            type: "simulator",
            label: "Amount",
            min: 1,
            max: 10,
            initial: 2,
            values: [1, 3],
          },
        },
      },
    });
    await page.reload();
    await page.getByRole("button", { name: "Adjust chart" }).click();
    const frame = page.frameLocator('iframe[title="Adjust chart"]');
    const range = frame.getByRole("slider");
    const initial = await frame.locator("polyline").getAttribute("points");
    await range.fill("8");
    await frame.locator("output").filter({ hasText: "8" }).waitFor();
    assert.notEqual(await frame.locator("polyline").getAttribute("points"), initial);
    assert.equal(
      await frame.locator("body").evaluate(() => typeof window.__TAURI_INTERNALS__),
      "undefined",
    );
    assert.equal(
      await frame.locator("body").evaluate(() => {
        try {
          void window.parent.document;
          return false;
        } catch {
          return true;
        }
      }),
      true,
    );
    await frame
      .locator("body")
      .evaluate(() =>
        window.parent.postMessage({ kind: "invoke", addon: "other", action: "send" }, "*"),
      );
    assert.equal(
      await page.evaluate(
        () => window.__T2E_TEST_CALLS__.filter((c) => c.command === "run_artifact_action").length,
      ),
      0,
    );
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
