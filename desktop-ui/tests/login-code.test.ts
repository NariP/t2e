import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
const src = resolve(import.meta.dirname, "../src");
test("login card handles enter, paste, focus, expiry, resend and cancel", async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
import {act} from "react";
import {createRoot} from "react-dom/client";
import {ApprovalCard} from "./components/approval-card";
const root=createRoot(document.querySelector("#root"));
window.IS_REACT_ACT_ENVIRONMENT=true;
window.sent=[];
window.draw=(id,expiresAt)=>act(async()=>root.render(<ApprovalCard key={id} approval={{id,kind:"loginCode",title:"Example (문자) 인증번호",details:"",code:{address:"https://fixture.test",length:6,expiresAt}}} onAnswer={async(allow,a)=>window.sent.push([allow,a])}/>));
window.act=act;
`,
    },
    alias: { "@": src },
    loader: { ".css": "empty" },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const view = mountDesktop(
    outputFiles[0].text,
    {
      async invoke() {
        return { language: "ko" };
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  const doc = view.doc;
  const w = doc.defaultView;
  await w.draw("one", Date.now() + 300000);
  assert.match(doc.body.textContent, /Example \(문자\) 인증번호/);
  assert.match(doc.body.textContent, /https:\/\/fixture.test/);
  const input = doc.querySelector('input[autocomplete="one-time-code"]');
  assert.ok(input);
  assert.ok(doc.activeElement === input);
  await w.act(async () => {
    const paste = new w.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "7Q-4 X19" } });
    input.dispatchEvent(paste);
  });
  assert.equal(input.value, "7Q4X19");
  await w.act(async () =>
    input.dispatchEvent(new w.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(w.sent)), [[true, { loginCode: "7Q4X19" }]]);
  assert.equal(input.value, "");
  assert.doesNotMatch(doc.body.innerHTML, /7Q4X19/);
  const composer = doc.body.appendChild(doc.createElement("textarea"));
  composer.focus();
  await w.draw("two", Date.now() + 300000);
  assert.ok(doc.activeElement === composer);
  await w.act(async () => doc.querySelector('[aria-label="인증 취소"]').click());
  assert.equal(w.sent[1][0], false);
  await w.draw("three", Date.now() - 1);
  assert.match(doc.body.textContent, /만료됨/);
  assert.ok(!doc.querySelector('input[autocomplete="one-time-code"]'));
  await w.act(async () =>
    Array.from(doc.querySelectorAll("button"))
      .find((e) => e.textContent.includes("새 인증번호 요청"))
      .click(),
  );
  assert.equal(w.sent[2][1].loginCode, "@resend");
});
