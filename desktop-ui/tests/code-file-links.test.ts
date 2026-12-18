import assert from "node:assert/strict";
import test from "node:test";
import { mediaReference } from "../src/lib/creative-media.ts";
import { fileReference, linkedFile } from "../src/lib/file-reference.ts";

test("absolute paths and local file links open in the code panel, not the media preview", () => {
  assert.deepEqual(fileReference("/work/site/preview.html"), { path: "/work/site/preview.html" });
  assert.deepEqual(fileReference("/work/a.ts:12"), { path: "/work/a.ts", line: 12 });
  assert.deepEqual(fileReference("reference/index_v2_6.html"), {
    path: "reference/index_v2_6.html",
  });
  assert.equal(fileReference("//example.com/x.html"), null);
  assert.deepEqual(linkedFile("file:///work/site/preview.html"), {
    path: "/work/site/preview.html",
  });
  assert.deepEqual(linkedFile("/work/my%20site/a.md"), { path: "/work/my site/a.md" });
  assert.deepEqual(linkedFile("reference/index.html"), { path: "reference/index.html" });
  for (const href of [
    "https://example.com/a.html",
    "file://server/a.html",
    "/work/clip.mp4",
    "#top",
  ])
    assert.equal(linkedFile(href), null, href);
  assert.equal(mediaReference("/work/site/page.html", "p", "page", "image"), null);
  assert.equal(mediaReference("/work/site/photo.png", "p", "photo", "image")?.kind, "image");
});

test("a reply's local file links and absolute paths open that file in the code panel", async (t) => {
  const { resolve } = await import("node:path");
  const { mountDesktop } = await import("../../tests/desktop/dom-fixture.mjs");
  const { buildUi } = await import("../../tests/support/ui.mjs");
  const src = resolve(import.meta.dirname, "../src");
  const result = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { ChatMarkdown } from "./components/chat-blocks/markdown";
        import { useCodeTarget } from "./lib/code-view";
        function Target() {
          const { path, sessionId } = useCodeTarget();
          return <output id="target">{sessionId}|{path}</output>;
        }
        const text = [
          "[preview](file:///work/site/preview.html)",
          "[guide](reference/index_v2_6.html)",
          "\`/work/site/notes.md\`",
          "![page](/work/site/page.html)",
        ].join("\\n\\n");
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<><ChatMarkdown text={text} projectId="bot" sessionId="chat" assistant canExecute={false} /><Target /></>));
      `,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
  });
  const view = mountDesktop(result.outputFiles[0].text, {});
  t.after(() => view.close());
  const opened = [];
  for (const [label, path] of [
    ["preview", "/work/site/preview.html"],
    ["guide", "reference/index_v2_6.html"],
    ["/work/site/notes.md", "/work/site/notes.md"],
    ["page", "/work/site/page.html"],
  ]) {
    const button = [...view.doc.querySelectorAll("button.file-ref")].find(
      (b) => b.textContent === label,
    );
    assert.ok(button, label);
    button.click();
    await view.find(
      () => view.doc.getElementById("target")?.textContent === `chat|${path}`,
      `${label} in the code panel`,
    );
    opened.push(path);
  }
  assert.equal(opened.length, 4);
});
