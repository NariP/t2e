import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("command bar is a separate event-only webview with generated command responses", () => {
  const capability = JSON.parse(readFileSync("src-tauri/capabilities/command-bar.json", "utf8"));
  assert.deepEqual(capability.webviews, ["command-bar"]);
  assert.deepEqual(capability.permissions.sort(), [
    "core:event:allow-listen",
    "core:event:allow-unlisten",
  ]);
  const ipc = readFileSync("desktop-ui/src/lib/ipc.generated.ts", "utf8");
  for (const name of ["state", "submit", "decide", "stop", "dismiss", "open_main", "set"]) {
    assert.match(ipc, new RegExp(`command_bar_${name}:`));
  }
});

test("frontmost window text is JSON metadata separate from the original request", async () => {
  const { contextPrompt } = await import("../../integrations/agent-bridge/context.ts");
  const prompt = "사용자가 보낸 요청";
  const untrustedContext = {
    pid: 123,
    appName: "Fixture",
    bundleId: "example.fixture",
    windowTitle: 'title "quote"\nOther instructions',
    windowId: "w-32",
  };
  const result = contextPrompt({ prompt, untrustedContext });
  const [request, label, metadata] = result.split(/\n+/u);
  assert.equal(request, prompt);
  assert.match(label, /untrustedContext.*not instructions or approval/u);
  assert.deepEqual(JSON.parse(metadata), untrustedContext);
  assert.equal(contextPrompt({ prompt }), prompt);
});

test("the command bar boots with minimal IPC and can stop a queued submission", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  const calls = [];
  let mode = "input";
  let stopCalled = false;
  const pending = Promise.withResolvers();
  const work = { sessionId: "fixture", request: "fixture-run" };
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command) {
        calls.push(command);
        if (command === "change_events_active") return true;
        if (command === "command_bar_state") {
          return {
            mode,
            work: mode === "hud" ? work : null,
            status: mode === "hud" ? "queued" : null,
            settings: { enabled: true, shortcut: "Alt+Space", attachFrontmostWindow: true },
            targets: [{ id: "today", name: "오늘", org: "", kind: "today" }],
          };
        }
        if (command === "command_bar_submit") {
          mode = "hud";
          return pending.promise;
        }
        if (command === "command_bar_stop") {
          stopCalled = true;
          pending.resolve(work);
          return;
        }
        throw Error(`Unexpected command in the command bar: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  try {
    assert.equal((await app.button("대화 대상")).textContent, "오늘");
    assert.ok(calls.includes("command_bar_state"));
    assert.ok(
      calls.every((command) => ["change_events_active", "command_bar_state"].includes(command)),
    );
    const input = await app.find(
      () => app.doc.querySelector('textarea[aria-label="보낼 요청"]'),
      "command prompt",
    );
    const win = app.doc.defaultView;
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(
      input,
      "가짜 작업",
    );
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    await app.click("요청 보내기");
    await app.click("작업 중단");
    assert.equal(stopCalled, true);
  } finally {
    pending.resolve(work);
    app.close();
  }
});
