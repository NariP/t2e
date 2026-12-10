import assert from "node:assert/strict";
import test from "node:test";
import { ui as panels } from "./addon-helpers.mjs";
import { conversationApp, dom, until } from "./conversation-helpers.mjs";

const saved = (app, key) =>
  JSON.parse(
    JSON.stringify(
      app.backend.calls
        .filter((c) => c.command === "save_app_data" && c.args.key === key)
        .map((c) => c.args.value),
    ),
  );
const stored = (value) =>
  JSON.parse(JSON.stringify(value), (_, v) =>
    typeof v === "number" ? Number(v.toPrecision(12)) : v,
  );

test("turning on the stall meter in settings records a frozen screen and typing delay to the profile, keeps the choice after a restart and stops recording when turned off", async (t) => {
  const app = await conversationApp(t);
  let view = await app.restart();
  let ui = dom(view);
  const general = await panels(view).openSettingsTab("일반");
  const toggle = () =>
    until(
      () =>
        [...general.querySelectorAll("label.ui-checkbox")]
          .find((el) => el.textContent.includes("막힘 측정 켜기"))
          ?.querySelector('[role="checkbox"]'),
      "stall meter",
    );
  assert.equal((await toggle()).getAttribute("aria-checked"), "false");
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(saved(app, "jank-probe"), [], "nothing is recorded while off");
  (await toggle()).click();
  await until(() => saved(app, "debug").some((v) => v.on === true), "debug saved on");
  await new Promise((r) => setTimeout(r, 100));
  const stalledUntil = Date.now() + 350;
  while (Date.now() < stalledUntil);
  const input = view.doc.querySelector('input[type="text"], input:not([type]), textarea');
  ui.type(input, "a");
  const record = await until(
    () => saved(app, "jank-probe").find((v) => v.blocks.length && v.keys.count),
    "stall record",
    15000,
  );
  assert.ok(
    record.blocks.some((b) => b.ms >= 250),
    "the frozen moment is recorded",
  );
  assert.ok(record.keys.count >= 1, "typing delay is measured");
  assert.ok(record.dom.nodes > 0 || Object.keys(record.dom).length > 0);
  assert.deepEqual(
    stored(await app.backend.invoke("read_app_data", { key: "jank-probe" })),
    stored(record),
  );

  view = await app.restart();
  ui = dom(view);
  const again = await panels(view).openSettingsTab("일반");
  const box = await until(
    () =>
      [...again.querySelectorAll("label.ui-checkbox")]
        .find((el) => el.textContent.includes("막힘 측정 켜기"))
        ?.querySelector('[role="checkbox"][aria-checked="true"]'),
    "stall meter stays on",
  );
  box.click();
  await until(() => saved(app, "debug").at(-1)?.on === false, "debug saved off");
  const before = saved(app, "jank-probe").length;
  const frozen = Date.now() + 350;
  while (Date.now() < frozen);
  await new Promise((r) => setTimeout(r, 11000));
  assert.equal(saved(app, "jank-probe").length, before, "no record after turning off");
});
