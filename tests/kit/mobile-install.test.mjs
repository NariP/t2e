import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
test("phone installation defers to a deliberate tap, works without a browser prompt, and retains the owner's theme", async () => {
  const { installUi } = await import("../../integrations/mobile/install.mjs");
  const w = new JSDOM(
    "<html><head><meta name=theme-color></head><body><select id=theme><option>system</option><option>light</option><option>dark</option></select><button id=install>Add</button><output id=install-help></output>",
    { url: "https://mac.work.ts.net" },
  ).window;
  let prompts = 0;
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  installUi(w);
  const event = new w.Event("beforeinstallprompt", { cancelable: true });
  event.prompt = async () => {
    prompts++;
  };
  event.userChoice = Promise.resolve({ outcome: "accepted" });
  w.dispatchEvent(event);
  assert.equal(prompts, 0);
  assert.equal(event.defaultPrevented, true);
  w.document.querySelector("#install").click();
  await Promise.resolve();
  assert.equal(prompts, 1);
  w.document.querySelector("#install").click();
  await Promise.resolve();
  assert.equal(prompts, 1);
  assert.ok(w.document.querySelector("#install-help").textContent.includes("Home Screen"));
  const theme = w.document.querySelector("#theme");
  theme.value = "dark";
  theme.dispatchEvent(new w.Event("change"));
  assert.equal(w.document.documentElement.dataset.theme, "dark");
  assert.equal(w.localStorage.getItem("t2e.remote.theme"), "dark");
  w.dispatchEvent(new w.Event("appinstalled"));
  assert.equal(w.document.querySelector("#install").hidden, true);
  w.close();
});
