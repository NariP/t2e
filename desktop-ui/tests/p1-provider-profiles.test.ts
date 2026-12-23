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
          export {
            CustomProviderRegistry,
            resolveCapabilitiesForProtocol,
            validateCustomProvider,
          } from "./src/components/custom-provider-registry.tsx";
          export {
            MultiProfileSwitcher,
            resolveEffectiveProfile,
          } from "./src/components/multi-profile-switcher.tsx";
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

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.CustomProviderRegistry, {
      providers: [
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
      ],
    });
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

test("MultiProfileSwitcher separates global default vs pinned profile and shows non-interruption notice", async () => {
  const { mod, dom, close } = await loadPart3();
  try {
    const profiles = [
      {
        id: "prof-global",
        runner: "claude",
        label: "Personal",
        accountHint: "acct-personal",
        orgId: "personal",
        isActive: true,
        connected: true,
      },
      {
        id: "prof-work",
        runner: "claude",
        label: "Work",
        accountHint: "acct-work",
        orgId: "work",
        isActive: false,
        connected: true,
      },
    ];

    const pinnedResolution = mod.resolveEffectiveProfile({
      profiles,
      globalDefaultId: "prof-global",
      pinnedProfileId: "prof-work",
    });
    assert.equal(pinnedResolution.source, "pinned");
    assert.equal(pinnedResolution.effectiveProfile?.id, "prof-work");

    const globalResolution = mod.resolveEffectiveProfile({
      profiles,
      globalDefaultId: "prof-global",
      pinnedProfileId: null,
    });
    assert.equal(globalResolution.source, "global");
    assert.equal(globalResolution.effectiveProfile?.id, "prof-global");

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.MultiProfileSwitcher, {
      runner: "claude",
      profiles,
      globalDefaultId: "prof-global",
      pinnedProfileId: "prof-work",
      scopeKind: "session",
      runningCount: 2,
      onSelectGlobal: () => {},
      onSelectPinned: () => {},
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /전역 기본 프로필/);
    assert.match(text, /고정 프로필|세션 고정/);
    assert.match(text, /새 실행부터|실행 중인 세션/);
  } finally {
    close();
  }
});
