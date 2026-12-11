import assert from "node:assert/strict";
import test from "node:test";
import { bundleScreen, countRenders, mountScreen } from "./render-harness.mjs";

const counted = {
  "components/inquiry-progress.tsx": "InquiryProgress",
  "components/followup-controls.tsx": "FollowupList",
  "components/capture-receipts.tsx": "CaptureReceipts",
  "components/chat-blocks/markdown.tsx": "ChatMarkdown",
};
const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
const session = {
  id: "s1",
  projectId: "p1",
  provider: "codex",
  title: "Thread",
  kind: "",
  status: "idle",
  archived: false,
  reviewOnly: false,
  model: null,
  effort: null,
  remoteId: null,
  settingsHistory: [],
  activities: [],
  updatedAt: at,
  messages: Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    role: i % 2 ? "assistant" : "user",
    text: `message ${i}`,
    at,
  })),
};

test("scrolling an open conversation redraws none of the rows or the controls under it", async (t) => {
  const stubs = Object.fromEntries(
    Object.entries(counted).map(([file, name]) => [
      file,
      (real) => `export * from ${JSON.stringify(real)};\n${countRenders(name)(real)}`,
    ]),
  );
  stubs["lib/use-streaming-messages.ts"] = (real) =>
    `import { useStreamingMessages as real } from ${JSON.stringify(real)};
export function useStreamingMessages(...args) {
  globalThis.renders.transcript = (globalThis.renders.transcript ?? 0) + 1;
  return real(...args);
}`;
  const view = mountScreen(
    await bundleScreen({ VirtualMessages: "@/components/virtual-messages" }, stubs),
    { height: 400 },
  );
  t.after(() => view.close());
  const s = view.screen;
  s.Host = function Host() {
    const ref = s.useRef(null);
    return s.createElement(
      "div",
      { ref, className: "scroll" },
      s.createElement(s.VirtualMessages, {
        session,
        projectId: "p1",
        name: "Codex",
        scrollRef: ref,
      }),
    );
  };
  await view.render("Host", {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  const shown = view.doc.querySelectorAll(".virtual-message").length;
  assert.ok(shown > 0 && shown < session.messages.length, `${shown} rows drawn`);
  assert.ok(view.renders.CaptureReceipts > 0, "receipts under user messages are drawn");
  view.reset();
  const scroller = view.doc.querySelector(".scroll");
  for (let i = 0; i < 3; i++) {
    scroller.dispatchEvent(new view.window.Event("scroll"));
    await view.settle();
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(view.doc.querySelectorAll(".virtual-message").length, shown);
  const { transcript, ...children } = view.renders;
  assert.ok(transcript >= 2, `the transcript redrew ${transcript} times while scrolling`);
  assert.deepEqual(children, {
    InquiryProgress: 0,
    FollowupList: 0,
    CaptureReceipts: 0,
    ChatMarkdown: 0,
  });
});
