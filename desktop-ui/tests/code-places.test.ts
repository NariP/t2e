import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { codePlaces } from "../src/lib/code-places.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
import type { Workspace } from "../src/lib/workspace.ts";

const task = (id: string, updatedAt: string, projectId = "web") => ({
  id,
  projectId,
  updatedAt,
  title: `Task ${id}`,
  kind: "bot-task",
  botId: "bot",
});
const data = {
  projects: [
    { id: "today", name: "Today", org: "all", assistant: true },
    { id: "web", name: "Web", org: "team" },
    { id: "api", name: "Api", org: "team" },
    { id: "other", name: "Other", org: "hobby" },
  ],
  sessions: [
    { id: "chat", projectId: "bot", title: "Chat", kind: "bot-chat", botId: "bot", updatedAt: "9" },
    task("old", "1"),
    task("new", "2", "api"),
    { id: "direct", projectId: "web", title: "Direct", kind: "", updatedAt: "3" },
  ],
  bots: [{ id: "bot", projectId: "bot", org: "team", scope: { kind: "projects", ids: ["web"] } }],
} as unknown as Workspace;

test("a project opens its own code and a bot or Today chat offers its own folder, then its newest task, then its projects", () => {
  assert.deepEqual(codePlaces(data, "web", "direct", textFor("ko")), {
    direct: { projectId: "web", sessionId: "direct" },
    places: [],
  });
  const bot = codePlaces(data, "bot", "chat", textFor("ko"));
  assert.equal(bot.direct, null);
  assert.deepEqual(
    bot.places.map((p) => [p.value, p.label]),
    [
      ["session:chat", "이 대화 폴더"],
      ["session:new", "Task new · Api"],
      ["session:old", "Task old · Web"],
      ["project:web", "Web"],
    ],
  );
  assert.equal(codePlaces(data, "bot", "old", textFor("ko")).places[0]?.value, "session:old");
  assert.deepEqual(
    codePlaces(data, "today", undefined, textFor("ko")).places.map((p) => p.projectId),
    ["web", "api", "other"],
  );
  const today = {
    ...data,
    sessions: [{ id: "day", projectId: "today", title: "Day", kind: "", updatedAt: "4" }],
  } as unknown as Workspace;
  assert.deepEqual(codePlaces(today, "today", "day", textFor("ko")).places[0], {
    value: "session:day",
    label: "이 대화 폴더",
    sessionId: "day",
    projectId: "today",
  });
});

const src = resolve(import.meta.dirname, "../src");
async function panelBundle() {
  return build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { CodeViewPanel } from "./components/code-view/panel";
        import { setCodeViewSession } from "./lib/code-view";
        setCodeViewSession("chat");
        const root = createRoot(document.getElementById("root"));
        window.open = (id) => root.render(<CodeViewPanel projectId={id} />);
      `,
    },
    plugins: [
      {
        name: "fixture",
        setup(builder) {
          builder.onLoad({ filter: /\/lib\/workspace\.ts$/ }, () => ({
            contents: `
              export const nativeWorkspace = true, remoteWorkspace = false;
              export const call = (name, args) => window.answer(name, args);
            `,
          }));
          builder.onLoad({ filter: /\/lib\/bots\.ts$/ }, () => ({
            contents: "export const useWorkspaceSelect = (select) => select(window.data);",
          }));
          builder.onLoad({ filter: /code-view\/editor\.tsx$/ }, () => ({
            contents: "export default ({ after }) => after;",
          }));
          builder.onLoad({ filter: /code-view\/markdown-view\.tsx$/ }, () => ({
            contents: "export const MarkdownView = ({ text }) => text;",
          }));
        },
      },
    ],
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
}

test("the code panel of a bot chat loads its own folder and stops saying loading after a failure", async (t) => {
  const bundle = await panelBundle();
  const view = mountDesktop(bundle.outputFiles[0]?.text ?? "", { invoke: async () => null });
  t.after(() => view.close());
  const w = view.doc.defaultView;
  view.doc.documentElement.lang = "ko";
  const asked: (string | null)[] = [];
  w.data = data;
  w.answer = async (_name: string, args: { sessionId: string | null; what: string }) => {
    asked.push(args.sessionId);
    if (args.what === "changes")
      return { base: "main", files: [{ path: "src/page.ts", added: 2, deleted: 0 }] };
    return { path: "src/page.ts", after: { text: "body" } };
  };
  w.open("bot");
  const text = () => view.doc.body.textContent;
  await view.find(() => text().includes("page.ts"), "changes of the conversation folder");
  assert.deepEqual([...new Set(asked)], ["chat"]);
  assert.match(view.doc.querySelector('[aria-label="코드를 볼 곳"]').textContent, /이 대화 폴더/);

  w.answer = async () => {
    throw "프로젝트 폴더가 없어요.";
  };
  view.doc.querySelector('[aria-label="새로고침"]').click();
  await view.find(() => text().includes("프로젝트 폴더가 없어요."), "reason");
  assert.doesNotMatch(text(), /불러오는 중|바뀐 파일이 없어요/);

  w.data = { ...data, projects: [], sessions: [], bots: [] };
  w.open("today");
  await view.find(() => text().includes("연결된 프로젝트가 없어요"), "nothing to open");
});

test("a plain folder hides changes, notes truncation and offers Finder for binary files", async (t) => {
  const bundle = await panelBundle();
  const view = mountDesktop(bundle.outputFiles[0]?.text ?? "", { invoke: async () => null });
  t.after(() => view.close());
  const w = view.doc.defaultView;
  view.doc.documentElement.lang = "ko";
  const revealed: unknown[] = [];
  w.data = data;
  w.answer = async (
    _name: string,
    args: { sessionId: string | null; what: string; input: { path?: string } },
  ) => {
    if (args.what === "changes") return { base: null, from: null, files: [], git: false };
    if (args.what === "files")
      return { files: ["blob.bin", "reference/index.html"], git: false, truncated: true };
    if (args.what === "reveal") return revealed.push([args.sessionId, args.input.path]);
    if (args.input.path === "blob.bin")
      return { path: "blob.bin", after: { skipped: "binary" }, before: { text: "" } };
    return {
      path: "reference/index.html",
      after: { text: "<h1>big</h1>", truncated: true },
      before: { text: "" },
    };
  };
  w.open("bot");
  const text = () => view.doc.body.textContent;
  await view.find(() => text().includes("reference/index.html"), "files of a plain folder");
  assert.doesNotMatch(text(), /Changes/);
  assert.match(text(), /Git 저장소가 아니라/);
  assert.match(text(), /처음 2개만/);
  const button = (label: string) =>
    [...view.doc.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  button("reference/index.html")?.click();
  await view.find(() => text().includes("<h1>big</h1>"), "truncated text");
  assert.match(text(), /앞부분 256KB만/);
  button("blob.bin")?.click();
  await view.find(() => text().includes("바이너리"), "binary note");
  await view.find(() => !!button("Finder에서 보기"), "Finder button");
  button("Finder에서 보기")?.click();
  await view.find(() => revealed.length > 0, "reveal");
  assert.deepEqual(revealed, [["chat", "blob.bin"]]);
});

test("a chat's own code folder", () => {
  const run = (t: Text) =>
    codePlaces(
      {
        projects: [{ id: "today", name: "Today", org: "all", assistant: true }],
        sessions: [{ id: "day", projectId: "today", title: "Day", kind: "", updatedAt: "4" }],
        bots: [],
      } as unknown as Workspace,
      "today",
      "day",
      t,
    ).places[0]?.label;
  assert.deepEqual(run(textFor("ko")), "이 대화 폴더");
  assert.deepEqual(run(textFor("en")), "This chat's folder");
});

test("feature folders prefer the current task or the newest task before the limit", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...task(`a${i}`, String(i)),
    featureId: "one",
    featureBranch: "feat/share",
  }));
  const snapshot = { ...data, sessions: [...rows, task("legacy", "0")] } as unknown as Workspace;
  const places = (id: string) =>
    codePlaces(snapshot, "bot", id, textFor("en")).places.filter((p) => p.sessionId);
  assert.deepEqual(
    places("missing").map((p) => p.sessionId),
    ["a9", "legacy"],
  );
  assert.equal(places("a0")[0]?.label, "Task a0 · feat/share · Web");
  assert.deepEqual(
    places("a0").map((p) => p.sessionId),
    ["a0", "legacy"],
  );
});
