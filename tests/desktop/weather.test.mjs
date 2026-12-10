import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
async function bundles() {
  return [
    [
      {
        manifest: await json("addons/weather-panel/artifact.json"),
        files: { "panels/weather.json": await json("addons/weather-panel/panels/weather.json") },
      },
      "local:bundled/weather-panel",
    ],
    [
      { manifest: await json("integrations/weather-forecast/artifact.json"), files: {} },
      "local:bundled/weather-forecast",
    ],
    [
      { manifest: await json("integrations/weather-places/artifact.json"), files: {} },
      "local:bundled/weather-places",
    ],
  ];
}
const requests = async (app) =>
  (await readFile(join(app.root, "fixture-connector-calls.jsonl"), "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => new URL(JSON.parse(line).url));

async function weatherPanel(t) {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  for (const [bundle, origin] of await bundles())
    await app.backend.invoke("artifact_library", {
      request: {
        op: "install",
        origin,
        bundle,
        context: bundle.manifest.kind === "connector" ? { organization: "personal" } : null,
      },
    });
  const view = await app.restart();
  Object.defineProperty(view.doc.defaultView, "crypto", {
    configurable: true,
    value: globalThis.crypto,
  });
  const h = ui(view);
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/weather");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("날씨"), "weather tab");
  return { app, view, h, body: () => h.activeBody() };
}

test("the weather panel finds a place by name and shows its current weather and three-day forecast from the chosen coordinates", async (t) => {
  const { app, view, h, body } = await weatherPanel(t);
  await view.find(
    () => body()?.querySelector(".weather-temperature"),
    "current location weather on open",
  );
  const before = (await requests(app)).length;
  h.type(body().querySelector('input[aria-label="날씨 지역"]'), "Seoul");
  await view.click("지역 찾기");
  const place = await view.find(
    () => [...body().querySelectorAll("button")].find((b) => b.textContent.startsWith("Seoul")),
    "Seoul result",
  );
  const search = (await requests(app)).slice(before);
  assert.equal(search.length, 1);
  assert.equal(
    search[0].origin + search[0].pathname,
    "https://geocoding-api.open-meteo.com/v1/search",
  );
  assert.equal(search[0].searchParams.get("name"), "Seoul");
  assert.equal(search[0].searchParams.get("language"), "ko");
  place.click();
  await view.find(
    () => body().querySelector("h3")?.textContent === "Seoul",
    "chosen place heading",
  );
  const forecast = (await requests(app)).slice(before + 1);
  assert.equal(forecast.length, 1);
  assert.equal(forecast[0].origin + forecast[0].pathname, "https://api.open-meteo.com/v1/forecast");
  assert.equal(forecast[0].searchParams.get("latitude"), "37.57");
  assert.equal(forecast[0].searchParams.get("longitude"), "126.98");
  assert.equal(forecast[0].searchParams.get("forecast_days"), "3");
  assert.equal(body().querySelector(".weather-temperature").textContent, "15°");
  assert.match(body().textContent, /체감 14° · 바람 7 km\/h/);
  const days = [...body().querySelectorAll(".tool-card")].map((el) => el.textContent);
  assert.deepEqual(days, [
    "2026-12-098° ~ 16° · 강수 10%",
    "2026-12-105° ~ 12° · 강수 40%",
    "2026-12-112° ~ 9° · 강수 70%",
  ]);
  assert.deepEqual(
    app.errors.filter(([c]) => c.startsWith("weather") || c === "run_artifact_action"),
    [],
  );
});

test("Use current Mac location asks the host for the location with permission and shows that place's weather, and a denied location shows a plain error", async (t) => {
  const { app, view, body } = await weatherPanel(t);
  const calls = () =>
    app.backend.calls
      .filter((c) => c.command === "weather_location")
      .map((c) => JSON.stringify(c.args));
  await view.find(() => body()?.querySelector(".weather-temperature"), "weather on open");
  assert.equal(calls()[0], JSON.stringify({ allowPrompt: false }));
  const before = (await requests(app)).length;
  await view.click("현재 Mac 위치 사용");
  await view.find(() => calls().length === 2, "second location request");
  assert.equal(calls()[1], JSON.stringify({ allowPrompt: true }));
  await view.find(
    () => body().querySelector("h3")?.textContent === "현재 Mac 위치",
    "current place heading",
  );
  const [forecast] = (await requests(app)).slice(before);
  assert.equal(forecast.searchParams.get("latitude"), "37.56");
  assert.equal(forecast.searchParams.get("longitude"), "126.98");
  await import("node:fs/promises").then((fs) => fs.writeFile(join(app.root, "deny-location"), ""));
  await view.click("현재 Mac 위치 사용");
  const alert = await view.find(() => body().querySelector('[role="alert"]'), "location error");
  assert.ok(!/Location access was denied/.test(alert.textContent), alert.textContent);
  assert.equal(body().querySelector(".weather-temperature"), null);
});
