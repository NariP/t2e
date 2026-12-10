import assert from "node:assert/strict";
export async function storageJourney(page, origin) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    let cleaned = false;
    let offered = true;
    let sleep = { duringWork: true, window: null };
    const item = { id: "cache/search.bin", bytes: 2_000_000_000, busy: false };
    window.__T2E_TEST_RESPONSES__ = {
      ...window.__T2E_TEST_RESPONSES__,
      storage_report: () => ({
        items: cleaned ? [] : [item],
        totals: { cache: cleaned ? 0 : item.bytes },
        reclaimable: cleaned ? 0 : item.bytes,
      }),
      storage_preview: ({ selected }) => {
        if (selected.join() !== item.id) throw Error("Incorrect cleanup selection");
        return { items: [item], ticket: 31 };
      },
      storage_clean: ({ ticket }) => {
        if (ticket !== 31) throw Error("Wrong confirmation");
        cleaned = true;
      },
      sleep_settings: () => ({
        settings: sleep,
        manual: "off",
        active: "off",
        localJobs: 0,
        error: null,
      }),
      sleep_save: ({ settings }) => {
        sleep = settings;
        return { settings: sleep, manual: "off", active: "off", localJobs: 0, error: null };
      },
      release_status: () => (offered ? "0.2.0" : null),
      release_install: ({ version }) => {
        if (version !== "0.2.0") throw Error("Wrong version");
        offered = false;
      },
      archived_report: () => [],
      system_status: () => ({
        memoryBytes: null,
        memoryUsed: null,
        diskAvailable: null,
        diskTotal: null,
        batteryPercent: null,
      }),
      storage_notice: () => null,
    };
  });
  await page.goto(origin);
  await page.getByRole("navigation").getByRole("button", { name: "Storage", exact: true }).click();
  await page.getByText("Cache · 2 GB", { exact: true }).click();
  const file = page.getByRole("checkbox", { name: "search.bin", exact: false });
  await file.check();
  await page.getByRole("button", { name: "Review cleanup" }).click();
  await page.getByRole("heading", { name: "Files to remove" }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await file.count(), 1);
  await page.getByRole("button", { name: "Review cleanup" }).click();
  await page.getByRole("button", { name: "Confirm cleanup", exact: true }).click();
  await page.getByText("Cache · 0 B", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: "During a daily schedule" }).check();
  await page.getByRole("button", { name: "Save schedule" }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Connections", exact: true })
    .click();
  await page.getByRole("navigation").getByRole("button", { name: "Storage", exact: true }).click();
  assert.equal(await page.getByLabel("From", { exact: true }).inputValue(), "23:00");
  assert.equal(await page.getByLabel("Until", { exact: true }).inputValue(), "07:00");
  await page.getByRole("button", { name: "Update to v0.2.0" }).click();
  await page.getByRole("button", { name: "Update to v0.2.0" }).waitFor({ state: "detached" });
}
