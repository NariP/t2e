import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildUi as build } from "../../tests/support/ui.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadPart3() {
  const dom = new JSDOM(
    '<!doctype html><html lang="ko"><body><div id="root"></div></body></html>',
    {
      url: "https://fixture.invalid/",
    },
  );
  if (!dom.window.requestAnimationFrame) {
    let frameTime = 0;
    dom.window.requestAnimationFrame = (cb: FrameRequestCallback) =>
      setTimeout(() => {
        frameTime += 16;
        cb(frameTime);
      }, 0) as unknown as number;
  }
  if (!dom.window.cancelAnimationFrame) {
    dom.window.cancelAnimationFrame = (id: number) => clearTimeout(id);
  }
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame,
    cancelAnimationFrame: dom.window.cancelAnimationFrame,
    DocumentFragment: dom.window.DocumentFragment,
    HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    KeyboardEvent: dom.window.KeyboardEvent,
    MouseEvent: dom.window.MouseEvent,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    ResizeObserver:
      globalThis.ResizeObserver ??
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });

  const dir = mkdtempSync(join(tmpdir(), "t2e-p1-part3-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          import React, { act } from "react";
          import { createRoot } from "react-dom/client";
          export { CustomProviderRegistry } from "./src/components/custom-provider-registry.tsx";
          export {
            resolveCapabilitiesForProtocol,
            validateCustomProvider,
          } from "./src/components/custom-provider-policy.ts";
          export { resolveEffectiveProfile } from "./src/lib/runner-profiles.ts";
          const roots = [];
          export function renderInto(target, Component, props) {
            const root = createRoot(target);
            roots.push(root);
            act(() => {
              root.render(React.createElement(Component, props));
            });
            return root;
          }
          export function unmountAll() {
            act(() => {
              while (roots.length) {
                const r = roots.pop();
                r?.unmount();
              }
            });
          }
        `,
        resolveDir: rootDir,
        loader: "tsx",
      },
      alias: { "@": resolve(rootDir, "src") },
      bundle: true,
      outfile: outFile,
      format: "esm",
      jsx: "automatic",
      loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
      define: {
        "process.env.NODE_ENV": '"test"',
        "import.meta.env.MODE": '"test"',
        "import.meta.env.DEV": "false",
      },
    });
    const mod = await import(pathToFileURL(outFile).href);
    return {
      mod,
      dom,
      close: () => {
        mod.unmountAll();
        dom.window.close();
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("CustomProviderRegistry validates endpoints and renders Guardrail 7 capability badges", async () => {
  const { mod, dom, close } = await loadPart3();
  try {
    assert.equal(
      mod.validateCustomProvider({
        name: "Local Ollama",
        protocol: "ollama-lmstudio",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelId: "qwen2.5-coder:32b",
        apiKeyVaultAlias: "",
        capabilities: ["local"],
      }),
      null,
    );
    assert.ok(
      mod.validateCustomProvider({
        name: "Bad URL",
        protocol: "openai-compatible",
        baseUrl: "ftp://invalid.local",
        modelId: "gpt-custom",
        apiKeyVaultAlias: "vault:key-1",
        capabilities: ["tools"],
      }),
    );
    assert.deepEqual(mod.resolveCapabilitiesForProtocol("ollama-lmstudio"), ["local"]);
    assert.ok(mod.resolveCapabilitiesForProtocol("openai-compatible").includes("tools"));

    dom.window.localStorage.setItem(
      "t2e.custom-llm-providers",
      JSON.stringify([
        {
          id: "cp-1",
          name: "Local Ollama",
          protocol: "ollama-lmstudio",
          baseUrl: "http://127.0.0.1:11434/v1",
          modelId: "qwen2.5-coder:32b",
          apiKeyVaultAlias: "",
          capabilities: ["local"],
        },
        {
          id: "cp-2",
          name: "Anthropic Direct",
          protocol: "anthropic-api",
          baseUrl: "https://api.example.invalid/v1",
          modelId: "claude-sonnet-custom",
          apiKeyVaultAlias: "vault:anthropic-key",
          capabilities: ["tools", "vision", "codeMode"],
        },
      ]),
    );
    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.CustomProviderRegistry, {});
    const text = rootEl.textContent ?? "";
    assert.match(text, /Local Ollama/);
    assert.match(text, /Anthropic Direct/);
    assert.match(text, /Tools/);
    assert.match(text, /Vision/);
    assert.match(text, /Code Mode/);
    assert.match(text, /Local/);
    assert.match(text, /Code Mode 미지원|제한/);
  } finally {
    close();
  }
});

test("a pinned profile wins over the global default, which wins over the active one", async () => {
  const { mod, close } = await loadPart3();
  try {
    const profiles = [
      { id: "prof-global", label: "Personal", isActive: false },
      { id: "prof-work", label: "Work", isActive: false },
      { id: "prof-active", label: "Active", isActive: true },
    ];
    const cases = [
      {
        globalDefaultId: "prof-global",
        pinnedProfileId: "prof-work",
        source: "pinned",
        id: "prof-work",
      },
      {
        globalDefaultId: "prof-global",
        pinnedProfileId: null,
        source: "global",
        id: "prof-global",
      },
      {
        globalDefaultId: "prof-global",
        pinnedProfileId: "gone",
        source: "global",
        id: "prof-global",
      },
      { globalDefaultId: "gone", pinnedProfileId: null, source: "fallback", id: "prof-active" },
    ];
    for (const { globalDefaultId, pinnedProfileId, source, id } of cases) {
      const resolved = mod.resolveEffectiveProfile({ profiles, globalDefaultId, pinnedProfileId });
      assert.deepEqual([resolved.source, resolved.effectiveProfile?.id], [source, id]);
    }
    assert.deepEqual(mod.resolveEffectiveProfile({ profiles: [], globalDefaultId: "gone" }), {
      source: "fallback",
      effectiveProfile: null,
    });
  } finally {
    close();
  }
});
