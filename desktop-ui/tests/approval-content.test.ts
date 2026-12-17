import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { presentApproval } from "../../integrations/agent-bridge/approval-presentation.ts";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("desktop and phone expose the same decisions, readable code, long preview and unknown inputs", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const { outputFiles } = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
 import {createRoot} from "react-dom/client";
 import {flushSync} from "react-dom";
 import {ApprovalCard} from "./components/approval-card";
 import {PhoneApprovalCard} from "./components/phone-approval-card";
 const root=createRoot(document.querySelector("#root"));
 window.draw=(approval)=>flushSync(()=>root.render(<>
 <ApprovalCard key={"d"+approval.id} approval={approval} onAnswer={async()=>{}}/>
 <PhoneApprovalCard key={"p"+approval.id} approval={approval} disabled answers={{}} answer={()=>{}} onChange={()=>{}}/>
 </>));`,
    },
    alias: { "@": src },
    loader: { ".css": "empty" },
    bundle: true,
    write: false,
    jsx: "automatic",
  });
  const view = mountDesktop(outputFiles[0].text, {}, { events: true });
  t.after(() => view.close());
  const { doc } = view;
  let id = 0;
  const draw = (presentation) => {
    doc.defaultView.draw({
      kind: "approval",
      id: String(++id),
      title: "fallback",
      details: "legacy",
      presentation,
    });
    const cards = [...doc.querySelectorAll(".approval-card,.tool-card")];
    assert.equal(cards.length, 2);
    assert.equal(
      cards[0].querySelector(".approval-preview").textContent,
      cards[1].querySelector(".approval-preview").textContent,
    );
    assert.ok(
      [...cards[1].querySelectorAll(":scope > button")].filter((b) => b.disabled).length === 2,
    );
    return cards;
  };
  for (const card of draw(presentApproval("terminal", { id: "local", text: "make demo" }))) {
    assert.equal(
      card.querySelector(".approval-preview > .approval-value pre").textContent,
      "make demo",
    );
    assert.ok(!card.querySelector(".approval-value button"));
  }
  const long = `${"paragraph\n".repeat(40)}last sentence`;
  const cards = draw(presentApproval("send_session", { targetId: "chat", instruction: long }));
  for (const card of cards) {
    const content = card.querySelector(".approval-preview > .approval-value");
    assert.ok(!content.textContent.includes("last sentence"));
    assert.match(content.textContent, /더 보기/);
    content.querySelector("button").click();
    await view.find(() => content.querySelector("pre").textContent === long, "full message");
  }
  for (const card of draw(
    presentApproval("browser_control", { action: "evaluate", script: "a()\nb()" }),
  )) {
    assert.ok(card.textContent.includes("대상을 확인할 수 없어요"));
    assert.ok(card.querySelector("details").open);
    assert.ok(card.textContent.includes("a()\nb()"));
  }
  for (const card of draw(presentApproval("custom_tool", { filter: "recent" }))) {
    assert.ok(card.textContent.includes("custom_tool"));
    assert.ok(card.querySelector("details").open);
    assert.ok(card.textContent.includes("recent"));
  }
});
