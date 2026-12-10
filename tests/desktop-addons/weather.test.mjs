import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("optional weather panel connects only in the selected org, obtains public forecasts on demand and handles denied Mac location", async (t) => {
  const host = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  const ui = mountDesktop(code, host);
  t.after(ui.close);
  await ui.button("Codex");
  assert.ok(![...ui.doc.querySelectorAll("button")].some((b) => b.textContent === "Weather"));
  const manifest = JSON.parse(await readFile("addons/weather-panel/artifact.json", "utf8"));
  const view = JSON.parse(await readFile("addons/weather-panel/panels/weather.json", "utf8"));
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      context: null,
      origin: "local:weather-test",
      bundle: { manifest, files: { "panels/weather.json": view } },
    },
  });
  ui.doc.defaultView.dispatchEvent(new ui.doc.defaultView.Event("t2e:addons"));
  await ui.click("Weather");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === "personal"),
    "organization ready",
  );
  await ui.field("Weather organization", "personal");
  await ui.click("Connect weather services");
  await ui.field("Place name", "Seoul");
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await ui.click("Search places");
  await ui.click("Seoul, South Korea");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some(
        (a) => a.textContent.includes("Seoul") && a.textContent.includes("15°C"),
      ),
    "selected city forecast",
  );
  assert.equal(host.calls.filter((c) => c.command === "weather_location").length, 0);
  await ui.click("Use current Mac location");
  await ui.find(
    () =>
      ui.doc.body.textContent.includes("Current Mac location") &&
      [...ui.doc.querySelectorAll("h3")].some((h) => h.textContent === "Current Mac location"),
    "current Mac forecast",
  );
  const log = join(host.root, "fixture-connector-calls.jsonl");
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((c) => [c.method, c.account]),
    [
      ["GET", null],
      ["GET", null],
      ["GET", null],
    ],
  );
  assert.deepEqual(
    calls.map((c) => new URL(c.url).hostname),
    ["geocoding-api.open-meteo.com", "api.open-meteo.com", "api.open-meteo.com"],
  );
  assert.equal(new URL(calls[1].url).searchParams.get("latitude"), "37.57");
  const before = await readFile(log, "utf8");
  await writeFile(join(host.root, "deny-location"), "fixture");
  await ui.click("Use current Mac location");
  await ui.find(
    () => ui.doc.querySelector('[role="alert"]')?.textContent.includes("denied"),
    "user denied location",
  );
  assert.equal(await readFile(log, "utf8"), before);
});
