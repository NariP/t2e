import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { isFirstLoad } from "../src/lib/chat-loading.ts";

test("only a conversation with no messages yet shows the loading screen", () => {
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [] }), true);
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [{}] }), false);
  assert.equal(isFirstLoad({ summaryOnly: false, messages: [] }), false);
  assert.equal(isFirstLoad({ messages: [] }), false);
});

const session = `{ id: "s", projectId: "p", provider: "codex", title: "Thread", status: "idle",
  settingsHistory: [], activities: [], approvals: [], updatedAt: "2026-01-01", messages: [], summaryOnly: true }`;
const LOADING = "대화 불러오는 중…";

test("the loading screen stays in place until its fade has ended, however long that takes", async (t) => {
  const view = await renderComponent(t, {
    setup: `
      import { useRef, useState } from "react";
      import { ChatLoading } from "./components/chat-loading";
      import { VirtualMessages } from "./components/virtual-messages";
      const session = ${session};
      const messages = [{ id: "1", role: "user", text: "Hello" }, { id: "2", role: "assistant", text: "Hi" }];
      function Host() {
        const scroll = useRef(null);
        const [loaded, setLoaded] = useState(false);
        window.load = () => setLoaded(true);
        const current = loaded ? { ...session, messages, summaryOnly: false } : session;
        return (
          <section>
            <ChatLoading session={current} />
            <div ref={scroll}>
              <VirtualMessages session={current} projectId="p" name="Codex" scrollRef={scroll} />
            </div>
          </section>
        );
      }
    `,
    component: "<Host />",
    invoke: () => new Promise(() => {}),
  });
  const w = view.doc.defaultView;
  const fade = Promise.withResolvers<void>();
  w.Element.prototype.getAnimations = function (this: Element) {
    return this.matches("[data-leaving]") ? [{ finished: fade.promise }] : [];
  };
  const loading = () => view.screen.queryByText(LOADING);
  const transcript = () => view.doc.querySelector(".virtual-messages");
  assert.ok(loading());
  assert.ok(!transcript(), "no transcript under the loading screen");
  await w.flush(async () => w.load());
  assert.equal(transcript()?.getAttribute("data-message-count"), "2");
  assert.ok(loading()?.closest("[data-leaving]"), "the screen fades over the messages");
  await w.flush(async () => fade.resolve());
  assert.ok(!loading(), "the screen is gone once the fade has ended");
});

test("without motion the loading screen leaves as soon as the messages arrive", async (t) => {
  const view = await renderComponent(t, {
    setup: `
      import { useState } from "react";
      import { ChatLoading } from "./components/chat-loading";
      function Host() {
        const [loaded, setLoaded] = useState(false);
        window.load = () => setLoaded(true);
        return <ChatLoading session={{ ...${session}, summaryOnly: !loaded }} />;
      }
    `,
    component: "<Host />",
    invoke: () => new Promise(() => {}),
  });
  const w = view.doc.defaultView;
  w.Element.prototype.getAnimations = () => [];
  assert.ok(view.screen.queryByText(LOADING));
  await w.flush(async () => w.load());
  assert.ok(!view.screen.queryByText(LOADING));
});

for (const [name, projectId, component] of [
  ["Today", "home", '<TodayWorkspace org="all" onProject={() => {}} />'],
  [
    "a project",
    "p",
    '<ProjectWorkspace org="personal" seed={{ projectId: "p", sessionId: "s", provider: "codex" }} />',
  ],
])
  test(`the loading screen of ${name} covers the composer and does not scroll with the messages`, async (t) => {
    const view = await renderComponent(t, {
      setup: `
        import { ProjectWorkspace } from "./components/project-workspace";
        import { TodayWorkspace } from "./components/today-workspace";
        import { workspaceStore } from "./lib/workspace-store";
        workspaceStore.setState({
          data: {
            projects: [
              { id: "home", name: "Today", org: "all", path: "", assistant: true },
              { id: "p", name: "Notes", org: "personal", path: "/work" },
            ],
            sessions: [{ ...${session}, projectId: ${JSON.stringify(projectId)} }],
            bots: [],
          },
          error: "",
        });
      `,
      component,
      invoke: () => new Promise(() => {}),
    });
    const cover = (await view.find(
      () => view.doc.querySelector(".chat-loading"),
      "loading screen",
    )) as HTMLElement;
    assert.ok(!cover.closest(".work-transcript, .today-scroll"), "outside the scrolled list");
    assert.ok(cover.parentElement?.querySelector("textarea"), "over the composer too");
  });
