import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

for (const language of ["en", "ko"] as const) {
  test(`weather renders neutral data and declared text in ${language}`, async (t) => {
    const view = await renderComponent(t, {
      language,
      setup: `import { WeatherPanel } from "./components/weather-panel";
        const source = {
          attribution: { label: { en: "Sky data", ko: "하늘 자료" }, url: "https://sky.example/" },
          privacyNote: { en: "Rounded position", ko: "반올림한 위치" }
        };`,
      component: "<WeatherPanel source={source} />",
      invoke: (command) => {
        if (command === "weather_location") return { latitude: 1, longitude: 2 };
        assert.equal(command, "weather_forecast");
        return {
          current: { temperature: 17, apparentTemperature: 16, windSpeed: 5, conditionCode: 1 },
          daily: [
            {
              date: "2026-12-09",
              minTemperature: 10,
              maxTemperature: 18,
              precipitationProbability: 30,
            },
          ],
        };
      },
    });
    const body = view.doc.body;
    assert.equal(body.querySelector("a")?.getAttribute("href"), "https://sky.example/");
    assert.ok(body.textContent?.includes(language === "en" ? "Sky data" : "하늘 자료"));
    assert.ok(body.textContent?.includes(language === "en" ? "Rounded position" : "반올림한 위치"));
    await view.find(() => body.textContent?.includes("17°"), "current temperature");
    assert.ok(body.textContent?.includes("10° ~ 18°"));
    assert.ok(body.textContent?.includes("30%"));
  });
}
