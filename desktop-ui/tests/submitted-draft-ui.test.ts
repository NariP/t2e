import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { JSDOM } from "jsdom";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const item = {
  id: "first",
  text: "원래 요청",
  files: [{ id: "file", name: "note.txt", size: 1, dataUrl: "data:text/plain;base64,QQ==" }],
};

async function bundle() {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { SubmittedMessage, useSubmittedDraft } from "./components/submitted-draft";
        const root = createRoot(document.getElementById("root"));
        function Timeline({ scope, ...props }) {
          const state = useSubmittedDraft(scope, []);
          window.update = action => flushSync(() => action(state));
          return <SubmittedMessage drafts={state.pending} failed={state.failedItems}
            projectId="project" onDismiss={state.dismissFailed} {...props} />;
        }
        window.show = props => flushSync(() => root.render(<Timeline {...props} />));
      `,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
  });
  return result.outputFiles[0].text;
}

let source: Promise<string> | undefined;
async function fixture(t: TestContext) {
  source ??= bundle();
  const view = mountDesktop(await source, {});
  t.after(() => view.close());
  return { doc: view.doc, win: view.doc.defaultView };
}

test("failed messages retain content with icon actions on the left and no restore banner", async (t) => {
  const { doc, win } = await fixture(t);
  const retried: unknown[] = [];
  const dismissed: string[] = [];
  const props = {
    scope: "today",
    failed: [item],
    onRetry: (entry: unknown) => retried.push(entry),
    onDismiss: (id: string) => dismissed.push(id),
  };
  win.show({ ...props, retryDisabled: true });
  const bubble = doc.querySelector(
    'article.work-message.user.is-failed[data-failed-message="first"]',
  );
  assert.ok(bubble);
  const actions = bubble.querySelector(".failed-message-row > .failed-message-actions:first-child");
  assert.ok(actions);
  const body = actions.nextElementSibling;
  assert.ok(body?.matches(".markdown"));
  assert.match(body.textContent, /원래 요청/u);
  assert.match(body.textContent, /note\.txt/u);
  assert.equal(bubble.querySelector(".failed-message-note")?.textContent, "전송하지 못했어요");
  assert.doesNotMatch(doc.body.textContent, /전송하지 못한 내용을 보관했어요\.|입력창으로 복원/u);
  const retry = actions.querySelector('button[aria-label="다시 보내기"]');
  const dismiss = actions.querySelector('button[aria-label="전송 취소"]');
  for (const button of [retry, dismiss]) {
    assert.ok(button?.querySelector("svg"));
    assert.equal(button.textContent, "");
    assert.equal(button.title, button.getAttribute("aria-label"));
  }
  assert.equal(retry.disabled, true);
  assert.equal(dismiss.disabled, false);
  retry.click();
  assert.deepEqual(retried, []);
  win.show(props);
  retry.click();
  dismiss.click();
  assert.deepEqual(retried, [item]);
  assert.deepEqual(dismissed, [item.id]);
});

test("failures are scoped and a retry or dismissal removes only the matching entry", async (t) => {
  const { doc, win } = await fixture(t);
  const other = { text: item.text, files: [] };
  type State = ReturnType<typeof import("../src/components/submitted-draft").useSubmittedDraft>;
  const failedIds = () =>
    Array.from(doc.querySelectorAll("[data-failed-message]"), (node: Element) =>
      node.getAttribute("data-failed-message"),
    );
  win.show({ scope: "today" });
  win.update((state: State) => {
    state.reject(item, item.id);
    state.reject(other, "second");
  });
  assert.deepEqual(failedIds(), ["first", "second"]);
  win.show({ scope: "project" });
  assert.deepEqual(failedIds(), []);
  win.show({ scope: "today" });
  win.update((state: State) => state.begin(item));
  assert.deepEqual(failedIds(), ["second"]);
  assert.match(doc.querySelector("[data-submitted-message]").textContent, /원래 요청/u);
  win.update((state: State) => state.dismissFailed("second"));
  assert.deepEqual(failedIds(), []);
  assert.ok(doc.querySelector("[data-submitted-message]"));
});

for (const name of ["today", "project"]) {
  test(`${name} workspace routes failures through the timeline without FailedDraft`, async () => {
    const code = await readFile(resolve(src, `components/${name}-workspace.tsx`), "utf8");
    assert.equal(code.includes("FailedDraft"), false);
    const timeline = code.slice(code.indexOf("<SubmittedMessage")).split("/>")[0];
    assert.match(timeline, /failed=\{submission\.failedItems\}/u);
    assert.match(timeline, /onRetry=/u);
    assert.match(timeline, /onDismiss=/u);
  });
}

test("a message being sent uses the same bubble rules as the saved one", async () => {
  const css = await readFile(resolve(src, "components/transcript.css"), "utf8");
  const { window } = new JSDOM(`<style>${css}</style>
    <div class="project-workspace"><div class="virtual-message">
      <article class="work-message user"><div class="markdown"><p>text</p></div></article></div>
      <article class="work-message user" data-submitted-message="x"><div class="markdown"><p>text</p></div></article>
    </div>`);
  const look = (article: Element) =>
    [article, article.querySelector(".markdown")].map((node) => {
      const style = window.getComputedStyle(node);
      return ["display", "width", "maxWidth", "padding", "background", "borderRadius"].map(
        (key) => style[key],
      );
    });
  const [saved, sending] = window.document.querySelectorAll("article");
  assert.equal(look(saved)[0][1], "fit-content");
  assert.deepEqual(look(sending), look(saved));
});
