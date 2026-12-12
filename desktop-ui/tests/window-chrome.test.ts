import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { applyWindowChrome, isMacDesktopOverlay } from "../src/lib/window-chrome.ts";

const main = { tauri: true, remote: false, pet: false, platform: "MacIntel" };

test("only a local macOS Tauri main window uses the overlay", () => {
  assert.equal(isMacDesktopOverlay(main), true);
  assert.equal(isMacDesktopOverlay({ ...main, platform: "Mozilla/5.0 (macOS)" }), true);
  for (const override of [
    { tauri: false },
    { remote: true },
    { pet: true },
    { platform: "Win32" },
    { platform: "Linux x86_64" },
    { platform: "" },
  ]) {
    assert.equal(isMacDesktopOverlay({ ...main, ...override }), false, JSON.stringify(override));
  }
});

test("applying and clearing window chrome updates only the root overlay attribute", () => {
  const { document } = new JSDOM("<!doctype html><html data-theme='dark'></html>").window;
  const root = document.documentElement;
  applyWindowChrome(document, true);
  assert.equal(root.dataset.windowChrome, "macos-overlay");
  assert.equal(root.getAttribute("data-window-chrome"), "macos-overlay");
  applyWindowChrome(document, false);
  assert.equal(root.hasAttribute("data-window-chrome"), false);
  assert.equal(root.dataset.theme, "dark");
});
