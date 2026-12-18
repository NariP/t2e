import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import * as labels from "../src/lib/session-status.ts";

test("Today shows only active session statuses", () => {
  for (const status of ["running", "waiting", "queued", "sleeping"]) {
    assert.equal(labels.shouldShowTodayStatus({ status }), true, status);
  }
  for (const status of ["idle", "completed", "failed", "stopped"]) {
    assert.equal(labels.shouldShowTodayStatus({ status }), false, status);
  }
});

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { TodayWorkspace } from "./components/today-workspace";
      const root = createRoot(document.getElementById("root"));
      window.unmount = () => root.unmount();
      root.render(<TodayWorkspace org="all" onProject={() => {}} />);
    `,
  },
  plugins: [
    {
      name: "today-host",
      setup(builder) {
        builder.onLoad({ filter: /\/host-commands\.ts$/ }, () => ({
          contents:
            "export const hostCommand = (name,args) => window.__TAURI_INTERNALS__.invoke(name,args);",
        }));
      },
    },
  ],
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
}).then((result) => result.outputFiles[0].text);

async function today(t: TestContext, status: string) {
  const projects = [
    { id: "home", assistant: true, org: "all", name: "Today" },
    { id: "work", org: "personal", name: "Project" },
  ];
  const session = {
    id: "chat",
    projectId: "home",
    provider: "claude",
    title: "Chat",
    updatedAt: "2026-01-01",
    status,
    messages: [{ id: "message", role: "user", text: "테스트 요청" }],
    activities: [],
    approvals: [],
    settingsHistory: [],
    followUps: [],
  };
  const view = mountDesktop(
    await bundle,
    {
      async invoke(name: string) {
        if (name === "workspace_sync")
          return {
            epoch: "test",
            revision: 1,
            reset: false,
            projects,
            sessions: [session],
            details: [],
            order: { projects: ["home", "work"], sessions: ["chat"] },
          };
        if (name === "today_overview")
          return { projects: 1, waiting: 0, running: 0, cards: [], openThreads: [] };
        if (name === "inbox_state") return { items: [], sources: [] };
        if (name === "read_profile_section") return null;
        return [];
      },
    },
    { events: true },
  );
  t.after(() => {
    view.doc.defaultView.unmount();
    view.close();
  });
  await view.find(
    () => view.doc.querySelector(".is-conversation .today-briefing-bar"),
    "Today conversation",
  );
  return view.doc;
}

test("an idle Today conversation has no status text or empty metadata row", async (t) => {
  const doc = await today(t, "idle");
  assert.doesNotMatch(doc.body.textContent, /idle/);
  assert.ok(!doc.querySelector(".transcript-meta"));
});

test("Today omits the project handoff even with an available project", async (t) => {
  const doc = await today(t, "idle");
  assert.doesNotMatch(doc.body.textContent, /프로젝트에서 이어가기/);
});

for (const [status, label] of [
  ["running", "실행 중"],
  ["waiting", "확인 필요"],
]) {
  test(`Today keeps the ${status} label`, async (t) => {
    const doc = await today(t, status);
    assert.equal(doc.querySelector(".transcript-meta output")?.textContent, label);
  });
}
