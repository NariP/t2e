import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
const src = resolve(import.meta.dirname, "../src");
const NOW = Date.UTC(2026, 0, 1);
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
window.draw=(id,expiresAt,extra={})=>act(async()=>root.render(<ApprovalCard key={id} approval={{id,kind:"loginCode",title:"Example (문자) 인증번호",details:"",code:{address:"https://fixture.test",length:6,expiresAt,...extra}}} onAnswer={async(allow,a)=>window.sent.push([allow,a])}/>));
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
    {
      events: true,
      configureWindow(w: Window & typeof globalThis) {
        w.Date.now = () => NOW;
      },
    },
  );
  t.after(() => view.close());
  const doc = view.doc;
  const w = doc.defaultView;
  await w.draw("one", NOW + 300000);
  assert.match(doc.body.textContent, /Example \(문자\) 인증번호/);
  assert.match(doc.body.textContent, /https:\/\/fixture.test/);
  await w.draw("framed", NOW + 300000, { frames: ["https://card.fixture.test"] });
  assert.match(doc.body.textContent, /https:\/\/fixture.test.*https:\/\/card.fixture.test/s);
  await w.draw("one", NOW + 300000);
  const input = doc.querySelector('input[autocomplete="one-time-code"]');
  assert.ok(input);
  assert.equal(doc.querySelector(".login-code-card time").textContent, "5:00");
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
  await w.draw("two", NOW + 300000);
  assert.ok(doc.activeElement === composer);
  await w.act(async () => doc.querySelector('[aria-label="인증 취소"]').click());
  assert.equal(w.sent[1][0], false);
  await w.draw("three", NOW - 1);
  assert.match(doc.body.textContent, /만료됨/);
  assert.ok(!doc.querySelector('input[autocomplete="one-time-code"]'));
  await w.act(async () =>
    Array.from(doc.querySelectorAll("button"))
      .find((e) => e.textContent.includes("새 인증번호 요청"))
      .click(),
  );
  assert.equal(w.sent[2][1].loginCode, "@resend");
  const fields = [
    { name: "앞자리", label: "본인확인 앞" },
    { name: "뒷자리", label: "본인확인 뒤" },
  ];
  await w.draw("four", NOW + 30000, { kind: "secret", fields });
  for (const { name, label } of fields) {
    assert.ok(doc.body.textContent.includes(name));
    assert.ok(doc.body.textContent.includes(label));
  }
  const inputs = Array.from(doc.querySelectorAll(".login-code-card input"));
  assert.equal(inputs.length, 2);
  assert.equal(doc.querySelector(".login-code-card time").textContent, "0:30");
  assert.ok(inputs.every((e) => e.type === "password" && e.autocomplete === "off"));
  const values = ["  $&! - 한 ", "@cancel"];
  inputs.forEach((e, i) => {
    e.value = values[i];
  });
  await w.act(async () =>
    inputs[1].dispatchEvent(new w.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })),
  );
  assert.equal(w.sent[3][1].loginCode, JSON.stringify(values));
  assert.ok(inputs.every((e) => !e.value));
  await w.draw("five", NOW - 1, { kind: "secret", fields });
  assert.doesNotMatch(doc.body.textContent, /새 인증번호 요청/);
  await w.act(async () =>
    Array.from(doc.querySelectorAll("button"))
      .find((e) => e.textContent.includes("다시 입력"))
      .click(),
  );
  assert.equal(w.sent[4][1].loginCode, "@retry");
  await w.draw("six", 0, { kind: "secret", fields, closed: true });
  assert.match(doc.body.textContent, /닫힘/);
  assert.doesNotMatch(doc.body.textContent, /만료됨/);
  assert.ok(!doc.querySelector(".login-code-card input"));
  await w.act(async () =>
    Array.from(doc.querySelectorAll("button"))
      .find((e) => e.textContent.includes("다시 입력"))
      .click(),
  );
  assert.equal(w.sent[5][1].loginCode, "@retry");
  await w.act(async () => doc.querySelector('[aria-label="입력 취소"]').click());
  assert.equal(w.sent[6][0], false);
});
