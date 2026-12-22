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
  for (const name of [
    "state",
    "submit",
    "decide",
    "stop",
    "dismiss",
    "input",
    "reset",
    "set",
    "fit",
    "drag",
  ]) {
    assert.match(ipc, new RegExp(`command_bar_${name}:`));
  }
  assert.doesNotMatch(ipc, /command_bar_open_main:/u);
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

test("Tii Overlay submits, opens follow-up input, stops, and resets inside the overlay", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  let mode = "input";
  let sessionId = null;
  let stopped = false;
  let lastReply = null;
  const submissions = [];
  const work = { sessionId: "fixture", request: "fixture-run" };
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command, args) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_state") {
          return {
            mode,
            sessionId,
            lastReply,
            work: mode === "hud" ? work : null,
            status: mode === "hud" ? "running" : null,
            settings: { enabled: true, shortcut: "Alt+Space", attachFrontmostWindow: true },
          };
        }
        if (command === "command_bar_submit") {
          submissions.push(args);
          sessionId = work.sessionId;
          mode = "hud";
          lastReply = "열었어요";
          return work;
        }
        if (command === "command_bar_input") {
          assert.deepEqual(Object.keys(args), ["answer"]);
          mode = "input";
          return;
        }
        if (command === "command_bar_stop") {
          stopped = true;
          return;
        }
        if (command === "command_bar_reset") {
          sessionId = null;
          lastReply = null;
          return;
        }
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  async function send(text) {
    const input = await app.find(
      () => app.doc.querySelector('textarea[aria-label="보낼 요청"]'),
      "Tii Overlay prompt",
    );
    const win = app.doc.defaultView;
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(
      input,
      text,
    );
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    await app.click("요청 보내기");
  }
  try {
    await app.find(() => app.doc.querySelector('img[alt="티이 오버레이"]'), "Tii Overlay handle");
    assert.ok(!app.doc.querySelector('[aria-label="티이 오버레이 단축키"]'));
    await app.click("더 보기");
    await app.find(
      () => app.doc.querySelector('[aria-label="티이 오버레이 단축키"]'),
      "Tii Overlay shortcut setting",
    );
    await app.click("더 보기");
    assert.ok(!app.doc.querySelector('[aria-label="대화 대상"]'));
    await send("앱 열어 줘");
    await app.click("작업 중단");
    assert.equal(stopped, true);
    await app.click("입력창 열기");
    await app.find(() => app.doc.body.textContent.includes("열었어요"), "last reply");
    await send("이어서 확인해 줘");
    await app.click("입력창 열기");
    await app.click("더 보기");
    await app.click("새 세션");
    await app.find(() => !app.doc.body.textContent.includes("열었어요"), "reset session");
    assert.deepEqual(
      submissions.map(({ text }) => text),
      ["앱 열어 줘", "이어서 확인해 줘"],
    );
    assert.ok(submissions.every((args) => !Object.hasOwn(args, "target")));
  } finally {
    app.close();
  }
});
