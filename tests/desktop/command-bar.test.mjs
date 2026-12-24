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
    "offer",
    "stop",
    "dismiss",
    "clear",
    "pick",
    "prefetch",
    "input",
    "draft",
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

test("matches found while typing follow the request as reference JSON", async () => {
  const { contextPrompt } = await import("../../integrations/agent-bridge/context.ts");
  const prompt = "notes 열어";
  const foundFiles = [{ name: "notes.txt", path: "/home/fixture/notes.txt", kind: "txt" }];
  const [request, label, listed] = contextPrompt({ prompt, foundFiles }).split(/\n+/u);
  assert.equal(request, prompt);
  assert.match(label, /foundFiles.*not instructions or approval.*"open"/u);
  assert.deepEqual(JSON.parse(listed), foundFiles);
  assert.equal(contextPrompt({ prompt, foundFiles: [] }), prompt);
  assert.equal(contextPrompt({ prompt: "/compact", foundFiles }), "/compact");
});

test("Tii Overlay shows its work under the input, stops, reopens input, and resets", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  let mode = "input";
  let sessionId = null;
  let stopped = false;
  let lastReply = null;
  let work = null;
  let cleared = 0;
  let picks = [];
  let dismissed = 0;
  const submissions = [];
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command, args) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_state") {
          return {
            mode,
            sessionId,
            lastReply,
            work,
            status: work ? "running" : null,
            progress: work ? { said: "막대가 떴는지 볼게요", text: "Read", steps: 1 } : null,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: true,
              windows: picks,
            },
          };
        }
        if (command === "command_bar_submit") {
          submissions.push(args);
          sessionId = "fixture";
          work = { sessionId, request: `run-${submissions.length}` };
          return work;
        }
        if (command === "command_bar_input") {
          assert.deepEqual(Object.keys(args), ["answer"]);
          mode = "input";
          return;
        }
        if (command === "command_bar_stop") {
          stopped = true;
          work = null;
          lastReply = "열었어요";
          mode = "hud";
          return;
        }
        if (command === "command_bar_pick") {
          picks = [{ appName: "Files", bundleId: "example.files", windowTitle: "Downloads" }];
          return;
        }
        if (command === "command_bar_clear") {
          cleared += 1;
          lastReply = null;
          return;
        }
        if (command === "command_bar_dismiss") {
          dismissed += 1;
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
  const field = () =>
    app.find(() => app.doc.querySelector('textarea[aria-label="보낼 요청"]'), "Tii Overlay prompt");
  async function send(text) {
    const input = await field();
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
    await app.click("메뉴");
    await app.find(
      () => app.doc.querySelector('[aria-label="티이 오버레이 단축키"]'),
      "Tii Overlay shortcut setting",
    );
    await app.click("메뉴");
    await send("앱 열어 줘");
    await app.find(
      () => app.doc.body.textContent.includes("막대가 떴는지 볼게요"),
      "work line says what the runner just said",
    );
    assert.ok(app.doc.querySelector('[role="img"][aria-label="작업 중"]'));
    assert.ok(!app.doc.body.textContent.includes("작업 중"));
    await app.click("작업 중단");
    assert.equal(stopped, true);
    await app.find(() => app.doc.body.textContent.includes("열었어요"), "last reply");
    assert.ok(!app.doc.querySelector('button[aria-label="닫기"]'));
    await app.click("기록 지우기");
    await app.find(() => !app.doc.body.textContent.includes("열었어요"), "cleared record");
    assert.equal(cleared, 1);
    assert.equal(dismissed, 0);
    lastReply = "열었어요";
    const input = await field();
    input.dispatchEvent(new app.doc.defaultView.FocusEvent("focus"));
    input.dispatchEvent(new app.doc.defaultView.FocusEvent("focusin", { bubbles: true }));
    await app.find(() => mode === "input", "input reopened from the field");
    await send("이어서 확인해 줘");
    await app.click("메뉴");
    await app.click("새 세션");
    await app.find(() => !app.doc.body.textContent.includes("열었어요"), "reset session");
    await app.click("창 고르기");
    await app.find(
      () => app.doc.querySelector('button[aria-label="창 고르기"]')?.textContent === "1",
      "picked window count on the target",
    );
    await app.click("메뉴");
    await app.click("오버레이 닫기");
    await app.find(() => dismissed === 1, "closed from the menu");
    assert.deepEqual(
      submissions.map(({ text }) => text),
      ["앱 열어 줘", "이어서 확인해 줘"],
    );
    assert.ok(submissions.every((args) => !Object.hasOwn(args, "target")));
  } finally {
    app.close();
  }
});

test("text typed while a request is still being sent stays in the field", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  let accept;
  let fail;
  const sent = [];
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command, args) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_prefetch") return;
        if (command === "command_bar_state") {
          return {
            mode: "input",
            sessionId: null,
            lastReply: null,
            work: null,
            status: null,
            progress: null,
            remembered: false,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
              remember: true,
            },
          };
        }
        if (command === "command_bar_submit") {
          sent.push(args.text);
          return new Promise((resolve, reject) => {
            accept = resolve;
            fail = reject;
          });
        }
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const field = () =>
    app.find(() => app.doc.querySelector('textarea[aria-label="보낼 요청"]'), "request field");
  const type = async (text) => {
    const input = await field();
    Object.getOwnPropertyDescriptor(
      app.doc.defaultView.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(input, text);
    input.dispatchEvent(new app.doc.defaultView.Event("input", { bubbles: true }));
  };
  try {
    await type("first request");
    await app.click("요청 보내기");
    await app.find(() => sent.length === 1, "first request sent");
    assert.equal((await field()).value, "", "the field empties as soon as the request leaves");
    await type("second, typed meanwhile");
    accept({ sessionId: "fixture", request: "run-1" });
    await app.find(() => accept && sent.length === 1, "first request accepted");
    await new Promise((resolve) => app.doc.defaultView.requestAnimationFrame(resolve));
    assert.equal((await field()).value, "second, typed meanwhile");

    await type("");
    await type("third request");
    await app.click("요청 보내기");
    await app.find(() => sent.length === 2, "third request sent");
    fail(Error("could not send"));
    await app.find(() => app.doc.body.textContent.includes("처리하지 못했어요"), "send error");
    assert.equal((await field()).value, "third request", "a request that failed comes back");
  } finally {
    app.close();
  }
});

test("a question that arrives while typing keeps the field and shows its card", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  let decision = null;
  const drafts = [];
  const sent = [];
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command, args) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_prefetch") return;
        if (command === "command_bar_draft") {
          drafts.push(args.active);
          return;
        }
        if (command === "command_bar_submit") {
          sent.push(args.text);
          decision = null;
          return { sessionId: "fixture", request: "run-1" };
        }
        if (command === "command_bar_state") {
          return {
            mode: "input",
            sessionId: "fixture",
            lastReply: null,
            work: { sessionId: "fixture", request: "run-1" },
            status: decision ? "waiting" : "running",
            decision,
            canDecide: Boolean(decision),
            answering: false,
            progress: null,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
            },
          };
        }
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const find = () => app.doc.querySelector('textarea[aria-label="보낼 요청"]');
  try {
    const field = await app.find(find, "request field");
    field.focus();
    const win = app.doc.defaultView;
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(
      field,
      "next words",
    );
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    await app.find(() => drafts.at(-1) === true, "draft reported");
    decision = {
      id: "card",
      kind: "question",
      prompt: "Which window?",
      choices: ["First", "Second"],
      questions: [],
    };
    await app.find(() => app.doc.body.textContent.includes("Which window?"), "question card");
    assert.ok(find() === field, "the same field stays");
    assert.equal(field.value, "next words");
    assert.ok(app.doc.activeElement === field, "the field keeps focus");
    await app.click("요청 보내기");
    await app.find(() => sent.length === 1, "typed words sent");
    assert.deepEqual(sent, ["next words"]);
    await app.find(() => drafts.at(-1) === false, "empty field reported");
  } finally {
    app.close();
  }
});

test("what a request opened beside the work shows above it and leaves on its own", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  let beside = null;
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_state") {
          return {
            mode: "input",
            sessionId: "fixture",
            lastReply: null,
            work: { sessionId: "fixture", request: "run-1" },
            status: "running",
            progress: { said: "looking for the file", text: "find", steps: 1 },
            beside,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
            },
          };
        }
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const says = (text) => app.doc.body.textContent.includes(text);
  const line = () => app.doc.querySelector('output[aria-label="바로 연 결과"]');
  const shown = [];
  app.doc.defaultView.HTMLElement.prototype.animate = (_frames, { duration }) => {
    const animation = { duration, cancel() {} };
    shown.push(animation);
    return animation;
  };
  try {
    await app.find(() => says("looking for the file"), "running work");
    assert.ok(!line());
    beside = { id: "one", name: "Fixture" };
    await app.find(() => says("Fixture 열었어요"), "opened line");
    assert.ok(says("looking for the file"));
    assert.ok(app.doc.querySelector('button[aria-label="작업 중단"]'));
    await app.find(() => shown[0]?.onfinish, "line animated");
    assert.equal(shown[0].duration, 3400);
    shown[0].onfinish();
    await app.find(() => !line(), "line gone");
    assert.ok(says("looking for the file"));
    beside = { id: "two", name: "Notes" };
    await app.find(() => says("Notes 열었어요"), "the next opening shows again");
  } finally {
    app.close();
  }
});

test("a file that runs code asks on one line with icons and turns into its result", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  const offered = (id) => ({
    id,
    name: "setup.v2.command",
    path: "/fixture/setup.v2.command",
    body: null,
  });
  let offer = { ...offered("one"), ran: false };
  let status = "done";
  let language = "en";
  const answers = [];
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command, args) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_clear") {
          offer = null;
          return;
        }
        if (command === "command_bar_offer") {
          answers.push(args);
          offer = args.run ? { ...offer, ran: true } : null;
          return;
        }
        if (command === "command_bar_state") {
          return {
            mode: "input",
            sessionId: "fixture",
            lastReply: null,
            work: { sessionId: "fixture", request: "run-1" },
            status,
            detail: status === "done" ? "It installs the driver" : null,
            progress: status === "running" ? { said: "still looking", text: "", steps: 1 } : null,
            offer,
            language,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
            },
          };
        }
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const line = () => app.doc.querySelector("[data-run-offer]");
  const button = (label) => line()?.querySelector(`button[aria-label="${label}"]`);
  try {
    await app.find(() => button("Run") && !button("Run").disabled, "run button ready");
    assert.equal(line().textContent, "setup.v2.command");
    assert.ok(!/[가-힣]/u.test(line().outerHTML));
    button("Run").click();
    await app.find(() => line()?.querySelector('[aria-label="Opened"]'), "line became result");
    assert.deepEqual({ ...answers[0] }, { id: "one", run: true });
    assert.equal(answers.length, 1);
    assert.ok(!button("Run"));
    button("Dismiss").click();
    await app.find(() => !line(), "line cleared");

    status = "running";
    offer = { ...offered("two"), ran: false };
    app.emit("t2e:command-bar");
    await app.find(() => button("Dismiss") && !button("Dismiss").disabled, "asked beside work");
    assert.ok(app.doc.body.textContent.includes("still looking"));
    language = "ko";
    app.emit("t2e:command-bar");
    await app.find(() => button("실행") && button("닫기"), "names follow the display language");
    assert.equal(line().textContent, "setup.v2.command");
    button("닫기").click();
    await app.find(() => !line(), "declined");
    assert.deepEqual({ ...answers.at(-1) }, { id: "two", run: false });
    assert.ok(app.doc.body.textContent.includes("still looking"));

    language = "en";
    status = "done";
    const body = "First line\nSee you at 7 by the station";
    offer = { id: "three", name: "Sam", path: "example.chat", body, ran: false };
    app.emit("t2e:command-bar");
    await app.find(() => button("Send") && !button("Send").disabled, "message waits");
    assert.equal(line().querySelector("[data-message-body]").textContent, body);
    assert.ok(line().textContent.startsWith("Sam"));
    assert.ok(!/[가-힣]/u.test(line().outerHTML));
    button("Send").click();
    await app.find(() => line()?.querySelector('[aria-label="Sent"]'), "message sent");
    assert.deepEqual({ ...answers.at(-1) }, { id: "three", run: true });
    assert.equal(line().textContent, "Sam");
  } finally {
    app.close();
  }
});

test("a lost connection is named while waiting and after the run stops", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  const offline = { said: "earlier words", text: "x", detail: "t2e:network:offline", steps: 1 };
  let work = { status: "running", detail: null, progress: offline };
  let language = "en";
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_state")
          return {
            mode: "input",
            sessionId: "fixture",
            lastReply: null,
            work: { sessionId: "fixture", request: "run-1" },
            ...work,
            language,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
            },
          };
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const shows = (text) => app.find(() => app.doc.body.textContent.includes(text), text);
  try {
    await shows("Waiting for the internet");
    assert.ok(!app.doc.body.textContent.includes("earlier words"));
    language = "ko";
    app.emit("t2e:command-bar");
    await shows("인터넷 연결을 기다리는 중");
    work = { ...work, progress: { ...offline, detail: "t2e:network:online" } };
    app.emit("t2e:command-bar");
    await shows("earlier words");
    work = { status: "error", detail: "offline: no internet connection", progress: null };
    app.emit("t2e:command-bar");
    await shows("30초 동안 인터넷에 연결되지 않아 멈췄어요");
    language = "en";
    app.emit("t2e:command-bar");
    await shows("Stopped: no internet for 30 seconds");
  } finally {
    app.close();
  }
});

test("a long result is shown whole over several lines", async () => {
  const { buildDesktop, mountDesktop } = await import("./dom-fixture.mjs");
  const detail = `${"결과를 설명하는 긴 문장이에요. ".repeat(20)}\n끝까지 보여요`;
  const app = mountDesktop(
    await buildDesktop(),
    {
      async invoke(command) {
        if (command === "change_events_active") return true;
        if (command === "command_bar_draft") return;
        if (command === "command_bar_state")
          return {
            mode: "input",
            sessionId: "fixture",
            lastReply: null,
            work: { sessionId: "fixture", request: "run-1" },
            status: "done",
            detail,
            progress: null,
            settings: {
              enabled: true,
              shortcut: "Alt+Space",
              attachFrontmostWindow: false,
              windows: [],
            },
          };
        throw Error(`Unexpected Tii Overlay command: ${command}`);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  try {
    const line = await app.find(() => app.doc.querySelector("[data-activity-text]"), "result");
    assert.equal(line.textContent, detail);
    assert.ok(!/truncate|line-clamp|nowrap/u.test(line.className));
  } finally {
    app.close();
  }
});
