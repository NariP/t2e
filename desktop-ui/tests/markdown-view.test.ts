import assert from "node:assert/strict";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi } from "../../tests/support/ui.mjs";
import { besideFile, pageKind, splitFrontMatter } from "../src/lib/page-view.ts";

const NOTES = [
  "---",
  "name: notes",
  "---",
  "# Report",
  "",
  "| Rank | Clip |",
  "|---|---|",
  "| 1 | First |",
  "",
  "[sheet](../sheets/frames.csv) and [guide](%EA%B0%80%EC%9D%B4%EB%93%9C.md#L7)",
  "",
  "- [x] sent",
  "- [ ] checked",
  "",
  "```t2e-secret",
  '{"label":"Never a card"}',
  "```",
].join("\n");
const files: Record<string, string> = {
  "research/REPORT.md": NOTES,
  "sheets/frames.csv": "a,b",
  "research/가이드.md": "# Guide",
  "page.html": "<h1>Page</h1>",
};

async function codePanel(t: TestContext, storage: Record<string, string> = {}) {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { CodeViewPanel } from "./components/code-view/panel";
        import { showInCodeView } from "./lib/code-view";
        import { workspaceStore } from "./lib/workspace-store";
        workspaceStore.setState({
          data: {
            projects: [{ id: "p", name: "Notes", org: "personal", path: "/work" }],
            sessions: [],
            bots: [],
          },
          error: "",
        });
        window.openCode = (next) => flushSync(() => showInCodeView({ sessionId: "s", tab: "files", ...next }));
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<CodeViewPanel projectId="p" />));
      `,
    },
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
  });
  const opened: string[] = [];
  const view = mountDesktop(
    bundle.outputFiles[0].text,
    {
      async invoke(command: string, args: { what: string; input: { path: string } }) {
        if (command !== "code_view") return null;
        const { what, input } = args;
        if (what === "changes") return { base: null, from: null, files: [], git: false };
        if (what === "files") return { files: Object.keys(files), git: false, truncated: false };
        if (what === "page") return { url: "about:blank" };
        opened.push(input.path);
        return { path: input.path, after: { text: files[input.path] ?? "" } };
      },
    },
    {
      storage,
    },
  );
  t.after(() => view.close());
  const w = view.doc.defaultView as unknown as Window & {
    openCode: (next: { path: string; line?: number }) => void;
  };
  const tab = (name: string) =>
    [...view.doc.querySelectorAll<HTMLElement>('.code-view-head [role="tab"]')].find(
      (el) => el.textContent === name,
    );
  const choose = async (name: string) => {
    const el = (await view.find(() => tab(name), `${name} tab`)) as HTMLElement;
    el.dispatchEvent(new view.doc.defaultView.MouseEvent("mousedown", { bubbles: true }));
    el.click();
  };
  const selected = () =>
    view.doc.querySelector('.code-view-head [role="tab"][aria-selected="true"]')?.textContent;
  const article = () => view.doc.querySelector<HTMLElement>(".code-view-main article");
  return { view, w, opened, tab, choose, selected, article };
}

test("only HTML and Markdown files offer the rendered view", () => {
  assert.equal(pageKind("docs/page.HTM"), "html");
  for (const path of ["README.md", "/abs/a b/NOTE.MD", "x.markdown", "x.mdx"])
    assert.equal(pageKind(path), "markdown", path);
  for (const path of ["a.ts", "md", "a.md.ts", ""]) assert.equal(pageKind(path), null, path);
});

test("a link in a document is found from the folder that holds the document", () => {
  assert.deepEqual(besideFile("/w/research/REPORT.md", "frames.jpg"), {
    path: "/w/research/frames.jpg",
  });
  assert.deepEqual(besideFile("research/REPORT.md", "./a/../b%20c.md?x=1#top"), {
    path: "research/b c.md",
  });
  assert.deepEqual(besideFile("README.md", "SPEC.md"), { path: "SPEC.md" });
  assert.deepEqual(besideFile("a/README.md", "../../up.md"), { path: "../up.md" });
  assert.deepEqual(besideFile("a/README.md", "code.ts#L12"), { path: "a/code.ts", line: 12 });
  for (const href of [
    "https://example.com/a.md",
    "mailto:a",
    "//host/a",
    "#part",
    "/abs.md",
    "",
    "docs/",
  ])
    assert.equal(besideFile("a/README.md", href), null, href);
});

test("a settings block at the top of a document is kept apart from its text", () => {
  assert.deepEqual(splitFrontMatter("---\nname: x\n---\n# T"), { front: "name: x", body: "# T" });
  assert.deepEqual(splitFrontMatter("# T\n---\na\n---\n"), {
    front: "",
    body: "# T\n---\na\n---\n",
  });
  assert.deepEqual(splitFrontMatter("---\nnot closed"), { front: "", body: "---\nnot closed" });
});

test("a Markdown file opens as code, is drawn on request, and is still drawn for the next document", async (t) => {
  const { view, w, choose, selected, article, opened } = await codePanel(t);
  w.openCode({ path: "research/REPORT.md" });
  await view.find(() => selected() === "코드", "code first");
  assert.ok(!article());
  await choose("화면");
  const doc = (await view.find(() => article(), "drawn document")) as HTMLElement;
  assert.equal(doc.querySelector("h1")?.textContent, "Report");
  assert.equal(doc.querySelectorAll("table td").length, 2);
  assert.match(doc.querySelector("pre")?.textContent ?? "", /^name: notes$/);
  assert.match(doc.textContent ?? "", /Never a card/);
  assert.ok(!doc.querySelector("input"), "no browser checkbox");
  assert.deepEqual(
    [...doc.querySelectorAll('li [role="img"]')].map((el) => el.getAttribute("aria-label")),
    ["완료", "미완료"],
  );
  assert.ok(!doc.querySelector(".chat-block"), "a file never makes a live card");

  const link = [...doc.querySelectorAll("button")].find((b) => b.textContent === "sheet");
  link?.click();
  await view.find(() => opened.includes("sheets/frames.csv"), "file next to the document");
  assert.equal(selected(), undefined, "a plain file has nothing to draw");

  w.openCode({ path: "research/가이드.md" });
  await view.find(() => article()?.textContent === "Guide", "next document is drawn");
  w.openCode({ path: "page.html" });
  await view.find(() => selected() === "코드", "HTML keeps its own choice");
});

test("a link that names a line opens the code even when documents are usually drawn", async (t) => {
  const { view, w, choose, selected, article } = await codePanel(t, {
    "t2e.code-view.markdown-mode": "page",
  });
  w.openCode({ path: "research/REPORT.md" });
  const doc = (await view.find(() => article(), "drawn document")) as HTMLElement;
  [...doc.querySelectorAll("button")].find((b) => b.textContent === "guide")?.click();
  await view.find(
    () =>
      view.doc.querySelector(".code-view-head strong")?.textContent === "research/가이드.md" &&
      selected() === "코드",
    "code at the named line",
  );
  await choose("화면");
  await view.find(() => article()?.textContent === "Guide", "drawn on request");
});

test("the file list keeps every file name readable and in order", async (t) => {
  const { view, w } = await codePanel(t);
  w.openCode({ path: "/work/research/REPORT.md" });
  await view.find(() => view.doc.querySelectorAll(".code-view-list li").length === 4, "files");
  for (const el of view.doc.querySelectorAll(".code-view-head strong, .code-view-list button")) {
    const path = el.querySelector("bdi");
    assert.equal(path?.getAttribute("dir"), "ltr");
    assert.equal(path?.textContent, el.getAttribute("title"));
  }
});
