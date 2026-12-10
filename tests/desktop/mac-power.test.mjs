import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const lastCall = (app, command) => app.backend.calls.filter((c) => c.command === command).at(-1);

async function openEnergy(view) {
  await view.click("잠자기 방지");
  return view.find(() => {
    const section = view.doc.querySelector(".energy-popover .energy-control");
    return section?.querySelector("output")?.textContent.includes("…") ? null : section;
  }, "keep-awake popover");
}
const shown = (section) => section.querySelector("output").textContent;
const pressed = (section, name) =>
  [...section.querySelectorAll(".energy-modes button")]
    .find((b) => b.textContent.trim() === name)
    ?.getAttribute("aria-pressed");
const daily = (section) =>
  Object.fromEntries(
    [...(section.querySelector('dl[aria-label="자동 잠자기 방지"]')?.children ?? [])].map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]),
  );

test("the keep-awake control sends Mac only, screen too and one-hour choices to the host and shows the mode the host reports", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    commands: {
      sleep_manual: async (_, forward) => {
        const view = await forward();
        return { ...view, active: view.manual };
      },
    },
  });
  const { view } = app;
  const section = await openEnergy(view);
  assert.equal(shown(section), "잠자기 방지 꺼짐");
  const steps = [
    ["Mac만 깨우기", { mode: "mac", hour: false }, "Mac만 깨워두는 중", "Mac만 깨우기"],
    ["화면도 켜두기", { mode: "display", hour: false }, "Mac과 화면을 켜두는 중", "화면도 켜두기"],
    ["Mac만 1시간", { mode: "mac", hour: true }, "Mac만 깨워두는 중", "Mac만 깨우기"],
    ["화면도 1시간", { mode: "display", hour: true }, "Mac과 화면을 켜두는 중", "화면도 켜두기"],
    ["끄기", { mode: "off", hour: false }, "잠자기 방지 꺼짐", "끄기"],
  ];
  for (const [button, args, text, mode] of steps) {
    const before = app.backend.calls.length;
    await view.click(button);
    await view.find(() => shown(section) === text && pressed(section, mode) === "true", text);
    const sent = app.backend.calls.slice(before).filter((c) => c.command === "sleep_manual");
    assert.deepEqual(
      sent.map((c) => ({ ...c.args })),
      [args],
      `${button} sends one manual request`,
    );
  }
  assert.ok(!app.errors.some(([command]) => command.startsWith("sleep_")), String(app.errors));
});

test("system status reads memory, disk and battery from the host and shows them on the Mac status card", async (t) => {
  const asked = [];
  const GB = 1024 ** 3;
  const app = await openApp(t, {
    language: "ko",
    commands: {
      system_status: (args) => {
        asked.push(args);
        return {
          memoryBytes: 16 * GB,
          memoryUsed: 6.5 * GB,
          diskAvailable: 120 * GB,
          diskTotal: 500 * GB,
          batteryPercent: 76,
        };
      },
    },
  });
  const { view } = app;
  const h = ui(view);
  view.doc.defaultView.location.hash = "vault";
  await view.click("로그인 관리");
  const trigger = await view.find(
    () =>
      view.doc.querySelector('[role="combobox"][aria-label="서비스 선택"]:not([data-disabled])'),
    "service select",
  );
  h.key(trigger, "Enter");
  (
    await view.find(() => h.byText('[role="option"]', "시스템 상태"), "system status option")
  ).click();
  const card = await view.find(
    () =>
      [...view.doc.querySelectorAll(".tool-card")].find(
        (el) => el.querySelector("h3")?.textContent === "시스템 상태",
      ),
    "system status card",
  );
  assert.deepEqual(asked, []);
  await view.click("상태 확인");
  await view.find(() => card.textContent.includes("배터리 76%"), "battery");
  assert.deepEqual(
    asked.map((args) => ({ ...args })),
    [{}],
  );
  const lines = [...card.querySelectorAll("p")].map((p) => p.textContent.trim());
  assert.ok(lines.includes("디스크 여유 120.0 / 500.0 GB"), lines.join(" | "));
  assert.ok(lines.includes("메모리 6.5 / 16.0 GB"), lines.join(" | "));
  assert.ok(lines.includes("배터리 76%"));
});

test("a daily wake window set from chat is saved for the power schedule and shown in the keep-awake control, also after reopening", async (t) => {
  const SET = "매일 밤 23시부터 아침 7시까지 깨워 둬";
  const app = await openApp(t, { language: "ko", visible: true });
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      [SET]: [
        { action: "settings", args: { changes: [{ key: "sleep.window", value: "23:00-07:00" }] } },
      ],
    }),
  );
  let view = app.view;
  const before = await openEnergy(view);
  assert.deepEqual(daily(before), { "작업 중": "켜짐", 매일: "꺼짐" });
  await view.click("잠자기 방지");
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  ui(view).type(box, SET);
  await view.click("요청 보내기");
  await view.find(
    () => view.doc.body.textContent.includes("off → 23:00-07:00 · 1분 안에 잠자기 방지에 반영"),
    "change reported in chat",
  );
  const after = await openEnergy(view);
  await view.find(() => daily(after).매일 === "23:00~07:00", "window in control");
  assert.deepEqual({ ...lastCall(app, "sleep_settings").args }, {});
  view = await app.restart();
  const reopened = await openEnergy(view);
  assert.deepEqual(daily(reopened), { "작업 중": "켜짐", 매일: "23:00~07:00" });
});
