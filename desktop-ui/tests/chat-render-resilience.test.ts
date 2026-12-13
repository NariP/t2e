import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { validateDiagram } from "../src/lib/chat-blocks.ts";

const src = resolve(import.meta.dirname, "../src");

async function bundle() {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { useState } from "react";
        import { ChatMarkdown } from "./components/chat-blocks/markdown";
        window.failures = [];
        const record = error => window.failures.push(String(error));
        const root = createRoot(document.getElementById("root"), {
          onUncaughtError: record, onCaughtError: record,
        });
        function Timeline({ messages }) {
          const [draft, setDraft] = useState("");
          return <>
            {messages.map((text, i) => (
              <article key={i}>
                <ChatMarkdown text={text} projectId="fixture" assistant canExecute={false} />
              </article>
            ))}
            <label>요청<textarea value={draft} onChange={event => setDraft(event.target.value)} /></label>
            <output id="draft">{draft}</output>
          </>;
        }
        window.show = messages => flushSync(() => root.render(<Timeline messages={messages} />));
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
  const win = view.doc.defaultView;
  t.after(() => view.close());
  t.after(() => assert.deepEqual(Array.from(win.failures), []));
  const show = (...messages: string[]) => win.show(["앞 메시지", ...messages, "**뒤 메시지**"]);
  const intact = () => {
    assert.equal(view.doc.querySelector("article:first-child p")?.textContent, "앞 메시지");
    assert.equal(view.doc.querySelector("article:last-of-type strong")?.textContent, "뒤 메시지");
  };
  return { ...view, show, intact };
}

const fence = (lang: string, body: string) => [`\`\`\`${lang}`, body, "```"].join("\n");
const ui = (element: object) => JSON.stringify({ root: "a", elements: { a: element } });

test("unterminated fences and mixed delimiters stay literal inside their own message", async (t) => {
  const { show, doc, intact } = await fixture(t);
  const inner = fence("t2e-ui", ui({ type: "Heading", props: { text: "nested" } }));
  const cases = [
    ["```ts\nconst unfinished = <div>", "const unfinished = <div>"],
    [`~~~~md\n${inner}\n~~~~`, inner],
    ["````md\n~~~ts\nconst n = 1\n~~~\n````", "~~~ts\nconst n = 1\n~~~"],
  ];
  show(...cases.map(([input]) => input));
  const blocks = Array.from(doc.querySelectorAll("pre code"), (el: Element) =>
    el.textContent.trimEnd(),
  );
  assert.deepEqual(
    blocks,
    cases.map(([, expected]) => expected),
  );
  assert.equal(doc.querySelector(".agent-ui, .chat-block-error"), null);
  intact();
});

test("empty, unsupported and syntactically broken Mermaid retain source and leave the render queue usable", async (t) => {
  const { show, doc, find, intact } = await fixture(t);
  const syntax = "flowchart TD\nA[unfinished -->";
  assert.equal(validateDiagram(syntax), syntax);
  const cases = ["", "unknownDiagram\nA --> B", syntax, "invalidType"];
  show(...cases.map((input) => fence("mermaid", input)));
  await find(() => {
    const outputs = [...doc.querySelectorAll(".chat-diagram output")];
    return (
      outputs.length === cases.length &&
      outputs.every((el) => el.textContent && !el.textContent.includes("작성 중…"))
    );
  }, "diagram errors");
  const sources = Array.from(
    doc.querySelectorAll(".chat-diagram details pre"),
    (el: Element) => el.textContent,
  );
  assert.deepEqual(sources, cases);
  assert.equal(doc.querySelector(".chat-diagram img, .chat-diagram-measure"), null);
  intact();
});

test("broken JSON, unknown nodes, missing props and excessive UI depth fail locally beside a valid card", async (t) => {
  const { show, doc, find, intact } = await fixture(t);
  const nested = (depth: number) => {
    const elements: Record<string, object> = {
      leaf: { type: "Text", props: { text: "valid depth" } },
    };
    let root = "leaf";
    for (let i = 0; i < depth; i++) {
      elements[`s${i}`] = { type: "Stack", props: {}, children: [root] };
      root = `s${i}`;
    }
    return JSON.stringify({ root, elements });
  };
  const complete = ui({ type: "Heading", props: { text: "응답" } });
  const cases = [
    ...Array.from({ length: complete.length }, (_, end) => complete.slice(0, end)),
    ui({ type: "Unknown", props: {} }),
    ui({ type: "Text" }),
    nested(9),
    ui({ type: "Stack", props: {}, children: ["a"] }),
  ];
  show([...cases, nested(8)].map((input) => fence("t2e-ui", input)).join("\n\n"));
  await find(() => doc.querySelector(".agent-ui p"), "valid card");
  const errors = doc.querySelectorAll("output.chat-block-error");
  assert.equal(errors.length, cases.length);
  for (const error of errors) assert.match(error.textContent, /화면 구성을 확인/);
  assert.equal(doc.querySelector(".agent-ui p").textContent, "valid depth");
  intact();
});

test("a 30KB log preserves the neighboring card input and an editable composer across updates", async (t) => {
  const { show, doc, field, find, intact } = await fixture(t);
  const card = fence(
    "t2e-ui",
    JSON.stringify({
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "작업 카드" }, children: ["field"] },
        field: { type: "TextInput", props: { label: "메모", name: "note" } },
      },
    }),
  );
  show("시작", card);
  await find(() => doc.querySelector(".agent-ui-card input"), "editable card");
  const input = await field("메모", "보존할 메모");
  const composer = await field("요청", "작성 중");
  const log = `${"log line 1234567890\n".repeat(1600)}END`;
  assert.ok(Buffer.byteLength(log) >= 30000);
  show(log, card);
  assert.equal(doc.querySelector("article:nth-child(2) p")?.textContent, log);
  assert.equal(doc.querySelector(".agent-ui-card input"), input);
  assert.equal(input.value, "보존할 메모");
  assert.equal(doc.querySelector("textarea"), composer);
  assert.equal(composer.value, "작성 중");
  await field("요청", "전송 전");
  await find(() => doc.querySelector("#draft")?.textContent === "전송 전", "continued typing");
  intact();
});
