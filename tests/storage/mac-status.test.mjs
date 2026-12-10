import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";

test(
  "Storage displays host memory, volume and available battery metrics from macOS",
  { skip: process.platform !== "darwin" || process.env.T2E_TEST_READ_MAC_METRICS !== "1" },
  async (t) => {
    const path = await mkdtemp(join(tmpdir(), "t2e-metrics-"));
    await writeFile(join(path, "fixture-marker"), "synthetic");
    const backend = host(buildFixtureBinary("maintenance-fixture"), path);
    const ui = mountDesktop(await buildDesktop(), backend);
    t.after(async () => {
      try {
        ui.close();
      } finally {
        await backend.close();
        await rm(path, { recursive: true, force: true });
      }
    });
    await ui.click("Storage");
    const metric = (label) =>
      [...ui.doc.querySelectorAll("dt")].find((x) => x.textContent === label)?.nextElementSibling
        ?.textContent;
    await ui.find(
      () => metric("Memory in use / installed")?.match(/[KMGT]B \/ \d+/u),
      "installed and in-use memory",
    );
    assert.match(metric("Available disk space"), /[KMGT]B \/ \d+/u);
    const s = await backend.invoke("system_status");
    assert.ok(s.memoryBytes >= s.memoryUsed && s.memoryUsed > 0);
    assert.ok(s.diskTotal >= s.diskAvailable && s.diskTotal > 0);
    assert.equal(metric("Battery"), s.batteryPercent === null ? "—" : `${s.batteryPercent}%`);
  },
);
