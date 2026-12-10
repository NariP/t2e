import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const pause = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

export async function writePackage(folder, manifest, files) {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "artifact.json"), JSON.stringify(manifest));
  for (const [path, value] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), JSON.stringify(value));
  }
}

export function sampleAddon(overrides = {}) {
  return {
    manifest: {
      schemaVersion: 1,
      packageId: "0f6d2c1e-5b7a-4c38-9a51-3e2f4d8b6a10",
      name: "Sample board",
      version: "1.0.0",
      kind: "addon",
      panels: [
        { id: "board", title: "Sample board", entry: "views/board.json" },
        { id: "notes", title: "Sample notes", entry: "views/notes.json" },
      ],
      headers: [
        { id: "open-board", title: "Board", panel: "board", placement: "button" },
        { id: "open-notes", title: "Notes", panel: "notes", placement: "menu" },
      ],
      scripts: [],
      ...overrides.manifest,
    },
    files: {
      "views/board.json": { type: "list", items: ["First card", "Second card"] },
      "views/notes.json": { type: "table", columns: ["Note"], rows: [["Remember the sample"]] },
      ...overrides.files,
    },
  };
}

export function ui(view) {
  const w = view.doc.defaultView;
  const mouse = (el) =>
    el.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  const key = (el, name) =>
    el.dispatchEvent(new w.KeyboardEvent("keydown", { bubbles: true, key: name }));
  const type = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value);
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const byText = (selector, text, root = view.doc) =>
    [...root.querySelectorAll(selector)].find((el) => el.textContent.trim() === text);
  const panel = () => view.doc.getElementById("workbench-panel");
  const tabs = () =>
    [...(panel()?.querySelectorAll('[role="tab"]') ?? [])].map((el) => el.textContent.trim());
  const activeBody = () =>
    [...(panel()?.querySelectorAll('[role="tabpanel"]') ?? [])].find((el) => !el.hidden);
  async function openSettingsTab(name) {
    await view.click("연결 및 설정");
    const tab = await view.find(() => byText('[role="tab"]', name), `${name} settings tab`);
    mouse(tab);
    return view.find(() => {
      const body = view.doc.getElementById(tab.getAttribute("aria-controls"));
      return body?.getAttribute("data-state") === "active" && body.firstElementChild ? body : null;
    }, `${name} settings panel`);
  }
  async function headerMenu(item) {
    key(await view.button("화면 도구 더 보기"), "Enter");
    const entry = await view.find(() => byText('[role="menuitem"]', item), `${item} menu item`);
    entry.click();
    await pause(0);
  }
  return { mouse, key, type, byText, panel, tabs, activeBody, openSettingsTab, headerMenu };
}

export async function installFromFolder(app, view, h) {
  const manager = await h.openSettingsTab("애드온");
  await view.click("폴더 열기");
  const preview = await view.find(
    () => manager.querySelector('[aria-label="설치 전 확인"]'),
    "install preview",
  );
  const details = Object.fromEntries(
    [...preview.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]),
  );
  await view.click("설치");
  await view.find(() => !manager.querySelector('[aria-label="설치 전 확인"]'), "installed");
  return details;
}

export async function installDirect(app, pkg, origin = "local:/synthetic/sample-board") {
  return app.backend.invoke("artifact_library", {
    request: { op: "install", origin, bundle: pkg, context: null },
  });
}

export async function seedConversation(app, { title, text, answer, org = "personal", path }) {
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  if (path) await mkdir(path, { recursive: true });
  const { id: project } = await act({ kind: "connectProject", org, path: path ?? app.root });
  const { id } = await act({ kind: "newThread", space: project, title });
  await act({ kind: "localExchange", id, text, answer });
  return { project, id };
}

export async function openConversation(view, title) {
  for (const [name, size] of [
    ["clientHeight", 800],
    ["clientWidth", 900],
  ])
    Object.defineProperty(view.doc.defaultView.Element.prototype, name, {
      configurable: true,
      get: () => size,
    });
  view.doc.defaultView.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      setTimeout(() => this.callback([{ isIntersecting: true, target }]), 0);
    }
    unobserve() {}
    disconnect() {}
  };
  await view.click("프로젝트");
  const row = await view.find(
    () =>
      [...view.doc.querySelectorAll(".project-nav-session")].find((el) =>
        el.textContent.includes(title),
      ),
    `${title} conversation`,
  );
  row.click();
}
