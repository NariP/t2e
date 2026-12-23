import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { registeredCommands } from "../../scripts/desktop-commands.mjs";
import { buildUi as build } from "../support/ui.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const nativeCommands = registeredCommands(
  readFileSync(new URL("../../src-tauri/src/main.rs", import.meta.url), "utf8"),
);

const bundlePromise = build({
  stdin: {
    contents: `
      import { createRoot } from "react-dom/client";
      import { OverlaySettings } from "./desktop-ui/src/components/overlay-settings";
      createRoot(document.getElementById("root")).render(<OverlaySettings />);
    `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
}).then((result) => result.outputFiles[0].text);

test("the Tii Overlay settings tab lists and removes selected windows and remembered requests", async () => {
  const windows = [
    { appName: "Fixture Notes", bundleId: "example.notes", windowTitle: "Minutes" },
    { appName: "Fixture Browser", bundleId: "example.browser", windowTitle: "" },
  ];
  const settings = {
    enabled: true,
    shortcut: "Alt+Space",
    attachFrontmostWindow: true,
    hudPosition: "top-right",
    windows,
    remember: true,
    allowSecretApps: false,
    allowSelf: false,
  };
  let remembered = Array.from({ length: 23 }, (_, n) => ({
    request: `open file ${n}`,
    name: `file-${n}.txt`,
    target: `/home/fixture/file-${n}.txt`,
    opensApp: false,
    uses: n,
    usedAt: 1_800_000_000 - n,
  }));
  remembered[0] = {
    ...remembered[0],
    request: "open notes",
    name: "Fixture Notes",
    opensApp: true,
  };
  const calls = [];
  const view = mountDesktop(await bundlePromise, {
    async invoke(command, args) {
      if (command === "change_events_active") return true;
      assert.ok(nativeCommands.has(command), `Unregistered command: ${command}`);
      calls.push([command, args]);
      if (command === "overlay_settings_set") Object.assign(settings, args);
      if (command === "overlay_window_forget") {
        settings.windows = args.window
          ? settings.windows.filter((kept) => kept.bundleId !== args.window.bundleId)
          : [];
      }
      if (command === "overlay_shortcut_forget") {
        remembered = args.request ? remembered.filter((kept) => kept.request !== args.request) : [];
      }
      return { settings: { ...settings }, remembered };
    },
  });
  const text = () => view.doc.body.textContent;
  const rows = (label) => view.doc.querySelectorAll(`ul[aria-label="${label}"] > li`).length;
  try {
    await view.find(() => rows("선택한 창") === 2, "selected windows");
    assert.match(text(), /Fixture Notes.*Minutes/u);
    assert.match(text(), /창 제목 없음/u);
    assert.equal(rows("실행 목록"), 20, "a long list starts with twenty lines");
    assert.match(text(), /"open notes"Fixture Notes · 앱/u);
    assert.match(text(), /file-1\.txt · \/home\/fixture\/file-1\.txt/u);
    await view.click("3개 더 보기");
    await view.find(() => rows("실행 목록") === 23, "the whole list");

    await view.click("Fixture Notes 선택 지우기");
    await view.find(() => rows("선택한 창") === 1, "one window removed");
    await view.click("open notes 기억 지우기");
    await view.find(() => rows("실행 목록") === 22, "one request removed");
    await view.click("기억해서 바로 열기");
    await view.find(() => settings.remember === false, "remembering turned off");
    await view.click("티투이 자신 조작 허용");
    await view.find(() => settings.allowSelf === true, "self control opened");
    assert.equal(settings.allowSecretApps, false, "secret apps stay closed until asked");

    const clear = () =>
      [...view.doc.querySelectorAll("button")].filter((b) => b.textContent === "모두 지우기");
    clear()[0].click();
    await view.find(() => text().includes("선택한 창이 없어요"), "no selected windows");
    clear()[0].click();
    await view.find(() => text().includes("아직 기억한 요청이 없어요"), "no remembered requests");
    assert.equal(clear().length, 0, "nothing left to clear");

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ["overlay_settings", {}],
      ["overlay_window_forget", { window: windows[0] }],
      ["overlay_shortcut_forget", { request: "open notes" }],
      ["overlay_settings_set", { remember: false }],
      ["overlay_settings_set", { allowSelf: true }],
      ["overlay_window_forget", { window: null }],
      ["overlay_shortcut_forget", { request: null }],
    ]);
  } finally {
    view.close();
  }
});
