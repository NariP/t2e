import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { buildUi, mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { startingLanguage, systemLanguage } from "../src/lib/system-language.ts";

const root = resolve(import.meta.dirname, "..");
let desktop: Promise<string> | undefined;

async function buildDesktop() {
  const bundle = await buildUi({
    entryPoints: [resolve(root, "src/bootstrap.ts")],
    alias: { "@": resolve(root, "src") },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    logLevel: "error",
    loader: {
      ".css": "empty",
      ".webp": "dataurl",
      ".png": "dataurl",
      ".svg": "dataurl",
      ".woff2": "empty",
      ".md": "text",
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
  });
  return bundle.outputFiles[0].text;
}

function open(t: TestContext, reported: string, served?: string) {
  desktop ??= buildDesktop();
  return desktop.then((code) => {
    const view = mountDesktop(
      code,
      {
        invoke: async (command: string) => {
          if (command === "workspace_query") return { revision: "1", rows: {} };
          if (command === "artifact_library") return [];
          return null;
        },
      },
      {
        configureWindow: (w: Window) => {
          Object.defineProperty(w.navigator, "language", { configurable: true, value: reported });
          if (served) w.document.documentElement.dataset.displayLanguage = served;
        },
      },
    );
    t.after(() => view.close());
    return view;
  });
}

test("the system language decides the first-run language: Korean for ko, English otherwise", () => {
  assert.equal(systemLanguage("ko-KR"), "ko");
  assert.equal(systemLanguage("ko"), "ko");
  assert.equal(systemLanguage("KO-kr"), "ko");
  for (const other of ["en-US", "ja-JP", "fr", "", undefined])
    assert.equal(systemLanguage(other), "en");
});

test("the app pages do not start in Korean before the script runs", async () => {
  for (const page of ["index.html", "remote/index.html"]) {
    const html = await readFile(resolve(root, page), "utf8");
    assert.match(html, /<html lang="en">/u, page);
  }
});

for (const [reported, language, menu] of [
  ["ko-KR", "ko", "주 메뉴"],
  ["en-US", "en", "Main menu"],
  ["ja-JP", "en", "Main menu"],
] as const) {
  test(`a first run on a ${reported} system starts in ${language}`, async (t) => {
    const view = await open(t, reported);
    assert.equal(view.doc.documentElement.lang, language);
    await view.find(
      () => view.doc.querySelector("#main-navigation")?.getAttribute("aria-label") === menu,
      menu,
    );
  });
}

test("a language the Mac wrote into the page wins over the language of the browser", () => {
  assert.equal(startingLanguage("ko", "en-US"), "ko");
  assert.equal(startingLanguage("en", "ko-KR"), "en");
  for (const unknown of [undefined, "", "ja"]) {
    assert.equal(startingLanguage(unknown, "ko-KR"), "ko");
    assert.equal(startingLanguage(unknown, "en-US"), "en");
  }
});

for (const [served, reported, menu] of [
  ["ko", "en-US", "주 메뉴"],
  ["en", "ko-KR", "Main menu"],
] as const) {
  test(`a page the Mac served in ${served} starts in ${served} on a ${reported} browser`, async (t) => {
    const view = await open(t, reported, served);
    assert.equal(view.doc.documentElement.lang, served);
    await view.find(
      () => view.doc.querySelector("#main-navigation")?.getAttribute("aria-label") === menu,
      menu,
    );
  });
}
