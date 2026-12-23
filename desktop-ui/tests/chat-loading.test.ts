import assert from "node:assert/strict";
import test from "node:test";
import { uiClock } from "../../tests/support/ui-clock.mjs";
import { renderComponent } from "../../tests/support/ui.mjs";
import { isFirstLoad } from "../src/lib/chat-loading.ts";

test("only a conversation with no messages yet shows the loading screen", () => {
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [] }), true);
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [{}] }), false);
  assert.equal(isFirstLoad({ summaryOnly: false, messages: [] }), false);
  assert.equal(isFirstLoad({ messages: [] }), false);
});

test("a conversation draws only the loading screen until its messages arrive, then takes the screen away", async (t) => {
  const view = await renderComponent(t, {
    setup: `
      import { useRef, useState } from "react";
      import { VirtualMessages } from "./components/virtual-messages";
      const session = { id: "s", projectId: "p", provider: "codex", title: "Thread", status: "idle",
        settingsHistory: [], activities: [], updatedAt: "2026-01-01", messages: [], summaryOnly: true };
      const messages = [{ id: "1", role: "user", text: "Hello" }, { id: "2", role: "assistant", text: "Hi" }];
      function Host() {
        const scroll = useRef(null);
        const [loaded, setLoaded] = useState(false);
        window.load = () => setLoaded(true);
        const current = loaded ? { ...session, messages, summaryOnly: false } : session;
        return (
          <div ref={scroll}>
            <VirtualMessages session={current} projectId="p" name="Codex" scrollRef={scroll} />
          </div>
        );
      }
    `,
    component: "<Host />",
    invoke: () => new Promise(() => {}),
  });
  const w = view.doc.defaultView;
  const clock = uiClock({ minimum: 300 });
  clock.attach(w);
  const loading = () => view.screen.queryByText("대화 불러오는 중…");
  const transcript = () => view.doc.querySelector(".virtual-messages");
  assert.ok(loading());
  assert.ok(!transcript(), "no transcript under the loading screen");
  await w.flush(async () => w.load());
  assert.equal(transcript()?.getAttribute("data-message-count"), "2");
  assert.ok(loading()?.closest("[data-leaving]"), "the screen starts to leave");
  await w.flush(() => clock.advance(300));
  assert.ok(!loading(), "the screen is gone");
});
