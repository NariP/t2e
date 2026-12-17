import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { renderProfile } from "../../desktop-ui/render-profile.ts";
import { uiClock } from "../support/ui-clock.mjs";
import { ui as panels } from "./addon-helpers.mjs";
import { conversationApp, dom, until } from "./conversation-helpers.mjs";
import { buildDesktop } from "./dom-fixture.mjs";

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
  const clock = uiClock({ intervals: true, minimum: 10000 });
  const app = await conversationApp(t, {}, { configureWindow: clock.attach });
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
  await clock.advance(10000);
  assert.deepEqual(saved(app, "jank-probe"), [], "nothing is recorded while off");
  (await toggle()).click();
  await until(() => saved(app, "debug").some((v) => v.on === true), "debug saved on");
  await until(() => clock.scheduled(10000), "probe registered");
  const stalledUntil = Date.now() + 350;
  while (Date.now() < stalledUntil);
  const input = view.doc.querySelector('input[type="text"], input:not([type]), textarea');
  ui.type(input, "a");
  await new Promise((resolve) =>
    view.doc.defaultView.requestAnimationFrame(() =>
      view.doc.defaultView.requestAnimationFrame(() =>
        view.doc.defaultView.requestAnimationFrame(resolve),
      ),
    ),
  );
  await clock.advance(10000);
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
  await until(async () => {
    const kept = stored(await app.backend.invoke("read_app_data", { key: "jank-probe" }));
    return isDeepStrictEqual(kept, stored(saved(app, "jank-probe").at(-1)));
  }, "the latest record kept in the profile");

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
  assert.equal(clock.scheduled(10000), false, "the probe timer was cancelled");
  await clock.advance(11000);
  assert.equal(saved(app, "jank-probe").length, before, "no record after turning off");
});

const renderMarks = (record) =>
  record.blocks.flatMap((b) => b.recent).filter((line) => /\brender:[\w:-]+ \d+ms$/.test(line));

async function stalledAfterDrawing(t, env) {
  const clock = uiClock({ intervals: true, minimum: 10000 });
  const replacements = renderProfile(env);
  const app = await conversationApp(
    t,
    {},
    {
      bundle: await buildDesktop(replacements),
      configureWindow: clock.attach,
    },
  );
  const view = await app.restart();
  const general = await panels(view).openSettingsTab("일반");
  const box = await until(
    () =>
      [...general.querySelectorAll("label.ui-checkbox")]
        .find((el) => el.textContent.includes("막힘 측정 켜기"))
        ?.querySelector('[role="checkbox"]'),
    "stall meter",
  );
  box.click();
  await until(() => saved(app, "debug").some((v) => v.on === true), "debug saved on");
  await until(() => clock.scheduled(10000), "probe registered");
  const frame = () => new Promise((resolve) => view.doc.defaultView.requestAnimationFrame(resolve));
  for (const page of ["오늘", "연결 및 설정", "오늘"]) {
    await view.click(page);
    await frame();
    const stalledUntil = Date.now() + 350;
    while (Date.now() < stalledUntil);
    await frame();
  }
  await clock.advance(10000);
  return until(
    () => saved(app, "jank-probe").find((v) => v.blocks.some((b) => b.ms >= 250)),
    "stall record",
    15000,
  );
}

test("a build made for render timing writes which part of the screen was drawn, and for how long, next to the stall it preceded", async (t) => {
  assert.deepEqual(renderProfile({}), {}, "an ordinary build keeps the ordinary renderer");
  const record = await stalledAfterDrawing(t, { T2E_PROFILE: "1" });
  const marks = renderMarks(record);
  assert.ok(marks.length > 0, `render time marks are recorded: ${JSON.stringify(record.blocks)}`);
  assert.ok(
    marks.every((line) => Number(/ (\d+)ms$/.exec(line)[1]) >= 4),
    "only draws of 4ms or longer are kept",
  );
});

test("an ordinary build records stalls without render time marks", async (t) => {
  const record = await stalledAfterDrawing(t, {});
  assert.deepEqual(renderMarks(record), []);
});
