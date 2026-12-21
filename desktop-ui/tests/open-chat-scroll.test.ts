import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const probe = (
  t: TestContext,
  target: { sessionId: string; messageId: string },
  identity: string,
) =>
  renderComponent(t, {
    setup: `
      import { useRef } from "react";
      import { captureSourceTarget, openCaptureSource } from "./lib/capture-records";
      import { useTranscriptFollow } from "./lib/reading-positions";
      openCaptureSource(${JSON.stringify(target)});
      function Probe() {
        const scroll = useRef(null);
        const stick = useRef(true);
        const follow = useTranscriptFollow(scroll, stick, ${JSON.stringify(identity)}, 1);
        return (
          <div ref={scroll}>
            <output data-away={String(follow.away)} data-target={String(!!captureSourceTarget())} />
          </div>
        );
      }
    `,
    component: "<Probe />",
  });

test("opening a conversation without naming a message shows its latest messages, now and later", async (t) => {
  const view = await probe(t, { sessionId: "chat", messageId: "" }, "chat");
  const state = view.doc.querySelector("output");
  assert.equal(state?.getAttribute("data-away"), "false", "it follows the bottom");
  assert.equal(state?.getAttribute("data-target"), "false", "no jump is left pending");
});

test("an open request with no conversation does not hold other conversations at the top", async (t) => {
  const view = await probe(t, { sessionId: "", messageId: "" }, "other");
  assert.equal(view.doc.querySelector("output")?.getAttribute("data-away"), "false");
});

test("opening a named message still holds the transcript for the jump", async (t) => {
  const view = await probe(t, { sessionId: "chat", messageId: "m1" }, "chat");
  const state = view.doc.querySelector("output");
  assert.equal(state?.getAttribute("data-away"), "true");
  assert.equal(state?.getAttribute("data-target"), "true");
});
