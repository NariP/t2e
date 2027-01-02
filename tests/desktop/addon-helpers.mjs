import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git } from "../support/git.mjs";
import { act } from "./conversation-helpers.mjs";
import { nextTask } from "./dom-fixture.mjs";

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
  const { type } = view;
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
    await nextTask();
  }
  async function today(text) {
    const box = await view.find(
      () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
      "Today composer",
    );
    type(box, text);
    await view.click("요청 보내기");
  }
  async function choose(label, option, root = view.doc) {
    const select = () => root.querySelector(`[role="combobox"][aria-label="${label}"]`);
    const trigger = await view.find(
      () => root.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
      `${label} select`,
    );
    key(trigger, "Enter");
    (await view.find(() => byText('[role="option"]', option), `${option} option`)).click();
    await view.find(() => select()?.textContent.includes(option), `${option} chosen`);
  }
  return {
    mouse,
    key,
    type,
    byText,
    panel,
    tabs,
    activeBody,
    openSettingsTab,
    headerMenu,
    choose,
    today,
  };
}

export async function connectCloudServer(view) {
  const settings = await ui(view).openSettingsTab("클라우드 서버");
  await view.field("클라우드 서버 이름", "Fixture Linux");
  await view.field("SSH 호스트 별칭", "fixture-worker");
  await view.click("클라우드 서버 연결");
  await view.find(
    () =>
      [...settings.querySelectorAll('[aria-label="연결된 클라우드 서버"] li')].some((li) =>
        li.textContent.includes("Fixture Linux"),
      ),
    "connected cloud server",
  );
}

export function privateRepository(root) {
  const folder = join(root, "fixture-private-repository");
  const run = (...args) => git(folder, ...args).trim();
  async function publish(message, change) {
    if (!(await readdir(folder).catch(() => null))) {
      await mkdir(folder, { recursive: true });
      run("init", "-q");
    }
    await change(folder);
    run("add", "-A");
    run("commit", "-q", "-m", message);
    const commit = run("rev-parse", "HEAD");
    await writeFile(join(root, "fixture-private-revision"), commit);
    await writeFile(join(root, "fixture-private-permission"), "granted");
    return commit;
  }
  return { folder, git: run, publish };
}

export async function previewDetails(view, root = view.doc) {
  const preview = await view.find(
    () => root.querySelector('[aria-label="설치 전 확인"]'),
    "install preview",
  );
  return Object.fromEntries(
    [...preview.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]),
  );
}

export async function installFromFolder(app, view, h) {
  const manager = await h.openSettingsTab("애드온");
  await view.click("폴더 열기");
  const details = await previewDetails(view, manager);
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
  if (path) await mkdir(path, { recursive: true });
  const { id: project } = await act(app, { kind: "connectProject", org, path: path ?? app.root });
  const { id } = await act(app, { kind: "newThread", space: project, title });
  await act(app, { kind: "localExchange", id, text, answer });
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
