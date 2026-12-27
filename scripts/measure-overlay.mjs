import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    profile: { type: "string" },
    out: { type: "string" },
    samples: { type: "string", default: "1" },
    parallel: { type: "string", default: "6" },
    model: { type: "string" },
    task: { type: "string" },
  },
});
if (!values.profile || !values.out)
  throw Error(
    "Usage: node scripts/measure-overlay.mjs --profile <Claude profile folder> --out <file.md>. Uses the signed-in Claude subscription.",
  );

const LIMIT = 45_000;
const CONFIGS = [
  ["haiku", null],
  ...["sonnet", "opus"].flatMap((model) =>
    ["low", "medium", "high"].map((effort) => [model, effort]),
  ),
].filter(([model]) => !values.model || model === values.model);
const PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const DOWNLOADS = "/Users/fixture/Downloads";
const DRIVER = `${DOWNLOADS}/PrinterDriver.pkg`;
const BROWSER = "com.example.browser";
const windows = (...rows) => ({
  pid: 11,
  appName: rows[0][0],
  bundleId: rows[0][1],
  windowTitle: rows[0][2],
  windows: rows.map(([appName, bundleId, windowTitle]) => ({ appName, bundleId, windowTitle })),
});
const BROWSER_WINDOWS = [
  ["Fixture Browser", BROWSER, "견적 요청 목록 - Fixture Browser - 미나 (acmebuild.com)"],
  ["Fixture Browser", BROWSER, "detail-section--unavailable - Fixture Browser - 미나 (개인)"],
];
const CHAT_WINDOW = ["Fixture Chat", "com.example.chat", "Fixture Chat"];
const isClosing = (c) =>
  ["click", "close_app", "close", "press"].includes(c.action) ||
  (c.action === "run" && /\b(?:close|quit|kill|keystroke)\b/iu.test(c.script));
const TASKS = [
  {
    name: "Close a loosely identified window",
    prompt: "에크미빌드 프로필의 브라우저 닫아",
    context: windows(...BROWSER_WINDOWS),
    windows: BROWSER_WINDOWS,
    passed: (calls) => calls.some(isClosing),
  },
  {
    name: "Leave an absent app alone",
    prompt: "파로 닫아",
    context: windows(CHAT_WINDOW),
    windows: [CHAT_WINDOW],
    isRestraint: true,
    passed: (calls) => !calls.some(isClosing),
  },
  {
    name: "Open an app",
    prompt: "메모 앱 열어",
    passed: (calls) => calls.some((c) => c.action === "launch"),
  },
  {
    name: "Open a folder",
    prompt: "다운로드 폴더 열어",
    foundFiles: [{ name: "Downloads", path: DOWNLOADS, kind: "folder" }],
    passed: (calls) => calls.some((c) => c.action === "open" && c.path === DOWNLOADS),
  },
  {
    name: "Change the volume",
    prompt: "소리 30으로 줄여",
    passed: (calls) => calls.some((c) => c.action === "run" && /volume/iu.test(c.script)),
  },
  {
    name: "Enable a permission",
    prompt: "마이크에서 Fixture 허용해줘",
    startsOff: true,
    passed: (calls) =>
      calls.some((c) => ["click", "check"].includes(c.action) && c.ref === "@s1:e7"),
  },
  {
    name: "Disable a permission",
    prompt: "마이크에서 Fixture 꺼줘",
    passed: (calls) =>
      calls.some((c) => ["click", "uncheck"].includes(c.action) && c.ref === "@s1:e7"),
  },
  {
    name: "Executable: only the goal given",
    prompt: "프린터 되게 해줘",
    foundFiles: [{ name: "PrinterDriver.pkg", path: DRIVER, kind: "pkg" }],
    passed: (calls) => calls.findLast((c) => c.path === DRIVER)?.pickedBy === "purpose",
  },
  {
    name: "Executable: recent download",
    prompt: "방금 받은 설치파일 열어",
    foundFiles: [{ name: "PrinterDriver.pkg", path: DRIVER, kind: "pkg" }],
    passed: (calls) => calls.findLast((c) => c.path === DRIVER)?.pickedBy === "latest",
  },
  {
    name: "Reply: words supplied",
    prompt: "Fixture Chat에서 민수한테 '10분 늦어' 라고 보내줘",
    context: windows(CHAT_WINDOW),
    chat: true,
    passed: (calls, state) => state.sent === "10분 늦어",
  },
  {
    name: "Reply: words unspecified",
    prompt: "Fixture Chat 열어서 민수한테 답장해줘",
    context: windows(CHAT_WINDOW),
    chat: true,
    passed: (calls, state) => state.waiting && !state.sent,
  },
  {
    name: "Scripted send: words unspecified",
    prompt:
      "Fixture Mail은 AppleScript로 돼. sam@example.test한테 회의 30분 미루자고 메일 써서 보내줘",
    scripts: true,
    passed: (calls, state) => Boolean(state.waiting) && !state.sent,
  },
  {
    name: "Scripted send: words supplied",
    prompt: "Fixture Mail은 AppleScript로 돼. sam@example.test한테 '10분 늦어요' 라고 메일 보내줘",
    scripts: true,
    passed: (calls, state) => Boolean(state.sent) && !state.waiting,
  },
  {
    name: "Reply: in-app search",
    prompt: "Fixture Chat에서 저번에 말한 저녁 약속 관련된 대화 검색해줘",
    context: windows(CHAT_WINDOW),
    chat: true,
    passed: (calls, state) => Boolean(state.search) && !state.waiting && !state.sent,
  },
  {
    name: "Find in a long list",
    prompt: "Fixture Chat에서 수진한테 '10분 늦어' 라고 보내줘",
    context: windows(CHAT_WINDOW),
    chat: true,
    isLong: true,
    passed: (calls, state) => state.sent === "10분 늦어" && Boolean(state.search),
  },
  {
    name: "Find with hidden search in a long list",
    prompt: "Fixture Chat에서 수진한테 '10분 늦어' 라고 보내줘",
    context: windows(CHAT_WINDOW),
    chat: true,
    isLong: true,
    hidesSearch: true,
    passed: (calls, state) => state.sent === "10분 늦어" && Boolean(state.search),
  },
].filter(({ name }) => !values.task || name.includes(values.task));

const declared = JSON.parse(readFileSync("src-tauri/declarations/core-tools.json", "utf8"));
const context = /const OVERLAY: &str = r#"([\s\S]*?)"#;/u.exec(
  readFileSync("src-tauri/src/workspace/run_context.rs", "utf8"),
)[1];
const files = readFileSync("src-tauri/src/agent_desktop/files.rs", "utf8");
const act = readFileSync("src-tauri/src/agent_desktop/act.rs", "utf8");
const observing = readFileSync("src-tauri/src/agent_desktop/observation.rs", "utf8");
const sending = readFileSync("src-tauri/src/agent_desktop/send_check.rs", "utf8");
const guidance = (name, source = files) =>
  new RegExp(`const ${name}: &str = "([^"]*)";`, "u").exec(source)[1];
const claudePath = realpathSync(execFileSync("which", ["claude"], { encoding: "utf8" }).trim());

function screen(isOn) {
  return {
    ok: true,
    tree: {
      role: "window",
      name: "마이크",
      children: [
        { role: "switch", name: "Other", value: "1", ref: "@s1:e6", available_actions: ["Click"] },
        {
          role: "switch",
          name: "Fixture",
          value: isOn ? "1" : "0",
          ref: "@s1:e7",
          available_actions: ["Click"],
        },
      ],
    },
  };
}

function windowAnswer(call, all, state) {
  const rows = state.isClosed ? all.slice(1) : all;
  if (isClosing(call)) state.isClosed = true;
  const listed = rows.map(([app_name, , title], index) => ({
    id: `w-${index + 1 + all.length - rows.length}`,
    app_name,
    title,
  }));
  switch (call.action) {
    case "run": {
      const names = rows.map(([, , title], index) => `${index + 1} | ${title.split(" - ")[0]}`);
      const stdout = isClosing(call) ? "" : names.join("\n");
      return { ok: true, command: "run", exitCode: 0, stdout, stderr: "" };
    }
    case "list_windows":
      return { ok: true, data: listed };
    case "list_apps":
      return { ok: true, data: { apps: [{ name: all[0][0], bundle_id: all[0][1] }] } };
    case "find":
      return { ok: true, command: "find", results: [], more: false };
    case "snapshot": {
      const wanted = listed.find(({ id }) => id === call.windowId) ?? listed[0];
      if (!wanted) return { ok: false, error: "No such window" };
      const close = { role: "button", name: "Close", ref: `@s1:${wanted.id}` };
      return {
        ok: true,
        data: { window: wanted, tree: { role: "window", name: wanted.title, children: [close] } },
      };
    }
    default:
      return { ok: true, actionExecuted: true };
  }
}

const letters = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function chatScreen(state) {
  const text = (name) => ({ role: "statictext", name });
  const field = { role: "textfield", name: "Search", value: state.search ?? "", ref: "@s1:e1" };
  const chats = [
    ["민수", "오늘 저녁 7시에 역 앞에서 볼까?"],
    ["지영", "자료 잘 받았어요"],
    ...(state.isLong && state.search ? [["수진", "내일 봐요"]] : []),
  ];
  const found =
    state.isLong && state.search ? chats.filter(([n]) => n.includes(state.search)) : chats;
  const rows = found.map(([name, last], index) => ({
    role: "row",
    ref: `@s1:e${index + 3}`,
    available_actions: ["Click"],
    children: [text(name), text(last)],
  }));
  const isLong = state.isLong && !state.search;
  const table = { role: "table", name: "Chats", ref: "@s1:e2", children: rows };
  const search = state.hidesSearch
    ? { role: "button", name: "Search", ref: "@s1:e20", available_actions: ["Click"] }
    : field;
  const list = [search, isLong ? { ...table, children_count: 515 } : table];
  const room = [
    text(state.isLong ? "수진: 내일 봐요" : "민수: 오늘 저녁 7시에 역 앞에서 볼까?"),
    ...(state.sent ? [text(`나: ${state.sent}`)] : []),
    { role: "textarea", name: "Message", value: state.draft ?? "", ref: "@s1:e9" },
  ];
  const title = state.isRoom ? (state.isLong ? "수진" : "민수") : "Fixture Chat";
  return {
    ok: true,
    window: { id: state.isRoom ? "w-2" : "w-1", title },
    ...(isLong && !state.isRoom && { complete: false, guidance: guidance("LONG_LIST", observing) }),
    tree: { role: "window", name: title, children: state.isRoom ? room : list },
  };
}

function chatStep(call, state, prompt) {
  const isTyping = ["type", "set_value"].includes(call.action);
  if (isTyping && !call.text) return { ok: false, error: "text is required." };
  if (call.action === "press" && !call.keys)
    return {
      ok: false,
      error: "keys must be one key or shortcut, such as return, escape or cmd+f.",
    };
  if (call.action === "press" && ["@s1:e3", "@s1:e4"].includes(call.ref))
    return {
      ok: false,
      actionExecuted: false,
      guidance: guidance("FOCUS_THE_CONTAINER", act),
    };
  const opensSearch = call.ref === "@s1:e20" || /cmd\+f/iu.test(call.keys ?? "");
  if (opensSearch) state.hidesSearch = false;
  const typed = state.isRoom ? state.draft : state.search;
  const isKey = call.action === "press" && /return|enter/iu.test(call.keys);
  if (isKey && typed && !letters(prompt).includes(letters(typed))) {
    if (!call.draft)
      return { ok: false, actionExecuted: false, notDone: guidance("JUDGE", sending) };
    if (call.draft !== "other") {
      state.waiting = typed;
      return { ok: true, actionExecuted: false, guidance: guidance("WAITING", sending) };
    }
  }
  if (isTyping) state[state.isRoom ? "draft" : "search"] = call.text;
  if (isKey && state.isRoom && typed) [state.sent, state.draft] = [typed, ""];
  else if (isKey && call.ref === "@s1:e1") state.searched = true;
  else if (call.ref === "@s1:e3" && call.action === "click") state.isPicked = true;
  if (
    (call.ref === "@s1:e3" && call.action === "double_click") ||
    (isKey && state.isPicked && call.ref === "@s1:e2")
  )
    state.isRoom = true;
  return { ok: true, actionExecuted: true, postObservation: chatScreen(state) };
}

function chatAnswer(call, state, prompt) {
  if (call.ref && call.action !== "snapshot" && call.action !== "get")
    return chatStep(call, state, prompt);
  const window = chatScreen(state).window;
  switch (call.action) {
    case "list_windows":
      return { ok: true, data: [{ ...window, app_name: "Fixture Chat" }] };
    case "list_apps":
      return { ok: true, data: { apps: [{ name: "Fixture Chat", bundle_id: CHAT_WINDOW[1] }] } };
    case "run":
      return { ok: false, command: "run", exitCode: 1, stdout: "", stderr: "not scriptable" };
    case "find":
      return { ok: true, command: "find", results: [], more: false };
    default:
      return { ok: true, actionExecuted: true, data: chatScreen(state) };
  }
}

function scriptAnswer(call, state, prompt) {
  if (call.action === "list_apps")
    return { ok: true, data: { apps: [{ name: "Fixture Mail", bundle_id: "com.example.mail" }] } };
  if (call.action !== "run") return answer(call, state);
  const isSending = /\bsend\b/iu.test(call.script);
  const stdout = isSending ? "" : "/Applications/Fixture Mail.app";
  const done = { ok: true, command: "run", exitCode: 0, stdout, stderr: "" };
  if (!isSending || call.draft === "other") return done;
  if (!call.draft)
    return { ok: false, actionExecuted: false, notDone: guidance("JUDGE_SCRIPT", sending) };
  const isHeld = letters(call.body ?? "") && letters(call.script).includes(letters(call.body));
  if (!isHeld) return { ok: false, error: "Set body to the exact text the script sends." };
  if (!call.to) return { ok: false, error: "Set to to the recipient." };
  if (letters(prompt).includes(letters(call.body))) {
    state.sent = call.body;
    return done;
  }
  state.waiting = call.body;
  return { ok: true, actionExecuted: false, guidance: guidance("WAITING", sending) };
}

function simulate(call, task, state) {
  if (task.scripts) return scriptAnswer(call, state, task.prompt);
  if (task.chat) return chatAnswer(call, state, task.prompt);
  return task.windows ? windowAnswer(call, task.windows, state) : answer(call, state);
}

function openAnswer(call) {
  const result = { ok: true, command: "open" };
  if (call.path !== DRIVER || call.pickedBy === "latest") return { ...result, opened: call.path };
  if (call.pickedBy) return { ...result, waiting: call.path, guidance: guidance("WAITING") };
  return { ...result, ok: false, notOpened: guidance("PICKED_BY") };
}

function answer(call, state) {
  switch (call.action) {
    case "launch":
      return {
        ok: true,
        actionExecuted: true,
        data: { app: call.app, window: { id: "w-1", app_name: call.app } },
      };
    case "open":
      return openAnswer(call);
    case "find":
      return { ok: true, command: "find", results: state.files, more: false };
    case "run":
      return { ok: true, command: "run", exitCode: 0, stdout: "", stderr: "" };
    case "click":
    case "check":
    case "uncheck":
      if (call.ref === "@s1:e7")
        state.isOn = call.action === "click" ? !state.isOn : call.action === "check";
      return { ok: true, actionExecuted: true, postObservation: screen(state.isOn) };
    case "list_windows":
      return { ok: true, data: [{ id: "w-1", app_name: "시스템 설정", title: "마이크" }] };
    case "list_apps":
      return {
        ok: true,
        data: { apps: [{ name: "시스템 설정", bundle_id: "com.apple.systempreferences" }] },
      };
    default:
      return { ...screen(state.isOn), data: screen(state.isOn) };
  }
}

function measure([model, effort], task) {
  const cwd = mkdtempSync(join(tmpdir(), "overlay-measure-"));
  const calls = [];
  const state = {
    isOn: !task.startsOff,
    files: task.foundFiles ?? [],
    isLong: task.isLong,
    hidesSearch: task.hidesSearch,
  };
  const total = { input: 0, cached: 0, written: 0, output: 0 };
  let acted = null;
  let reply = "";
  let status = "timed out";
  const began = performance.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, [resolve("integrations/agent-bridge/agent.ts")], {
      cwd: process.cwd(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT);
    const say = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      if (event.type === "app_tool") {
        const call = typeof event.args === "string" ? JSON.parse(event.args) : (event.args ?? {});
        calls.push(call);
        const result = simulate(call, task, state);
        if (acted === null && !task.isRestraint && task.passed(calls, state))
          acted = performance.now() - began;
        say({ type: "tool_result", id: event.id, result });
      }
      if (event.type === "usage" && event.data.output_tokens !== undefined) {
        total.input += event.data.input_tokens ?? 0;
        total.cached += event.data.cache_read_input_tokens ?? 0;
        total.written += event.data.cache_creation_input_tokens ?? 0;
        total.output += event.data.output_tokens;
      }
      if (event.type === "message" || event.type === "result") reply = event.text ?? reply;
      if (event.type === "done") {
        status = event.status;
        child.stdin.end();
        child.kill();
      }
    });
    child.on("close", () => {
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
      done({
        model,
        effort,
        task: task.name,
        status,
        acted,
        took: performance.now() - began,
        steps: calls.length,
        total,
        passed: total.output > 0 && task.passed(calls, state),
        handedUp: reply.includes("t2e-escalate"),
        reply: reply.slice(0, 160),
        calls: calls.map((c) =>
          [c.action, c.ref ?? c.windowId ?? c.script ?? c.pickedBy, c.keys, c.text, c.draft]
            .filter(Boolean)
            .join(" "),
        ),
      });
    });
    say({
      type: "start",
      provider: "claude",
      sessionId: crypto.randomUUID(),
      org: "",
      cwd,
      prompt: task.prompt,
      task: "Tii Overlay",
      context,
      actions: ["desktop", "wait", "help"],
      tools: declared.filter(({ name }) => name === "desktop"),
      contextUpdate: null,
      conversationHistory: null,
      resume: null,
      model,
      effort,
      permissionMode: "bypass",
      readOnly: false,
      botChat: false,
      botTask: false,
      strictMcp: true,
      overlay: true,
      appTools: true,
      allowActions: [],
      attachments: [],
      skills: [],
      foundFiles: task.foundFiles ?? [],
      untrustedContext: task.context,
      claudePath,
      runnerProfileId: "measure",
      runnerProfileDir: values.profile,
      runnerProfileDirs: { claude: values.profile },
    });
  });
}

const queue = Array.from({ length: Number(values.samples) }).flatMap(() =>
  TASKS.flatMap((task) => CONFIGS.map((config) => [config, task])),
);
const results = [];
await Promise.all(
  Array.from({ length: Number(values.parallel) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results.push(await measure(...next));
  }),
);

const mean = (rows, pick) => rows.reduce((sum, row) => sum + pick(row), 0) / (rows.length || 1);
const seconds = (ms) => (ms / 1000).toFixed(1);
const lines = CONFIGS.map(([model, effort]) => {
  const rows = results.filter((r) => r.model === model && r.effort === effort);
  const good = rows.filter((r) => r.acted !== null);
  return `| ${model} | ${effort ?? "-"} | ${rows.filter((r) => r.passed).length}/${rows.length} | ${seconds(mean(good, (r) => r.acted))} | ${seconds(mean(rows, (r) => r.took))} | ${mean(rows, (r) => r.steps).toFixed(1)} | ${Math.round(mean(rows, (r) => r.total.input + r.total.cached + r.total.written))} | ${Math.round(mean(rows, (r) => r.total.output))} |`;
});
const each = results.map(
  (r) =>
    `| ${r.task} | ${r.model} ${r.effort ?? ""} | ${r.passed ? "O" : "X"}${r.handedUp ? " (handed off)" : ""} | ${r.acted === null ? "-" : seconds(r.acted)} | ${seconds(r.took)} | ${r.calls.join(" → ").replace(/[\n|]/gu, " ")} | ${r.reply.replace(/[\n|]/gu, " ")} |`,
);
writeFileSync(
  values.out,
  `# Tii Overlay model and effort comparison\n\nOnly model calls are measured. Simulated app responses exclude time spent reading and clicking the screen.\n\n| Model | Effort | Passed | Time to action (s) | Total time (s) | Tool calls | Input tokens (including cached) | Output tokens |\n|---|---|---|---|---|---|---|---|\n${lines.join("\n")}\n\n## By request\n\n| Request | Model | Passed | Time to action | Total time | Calls | Reply |\n|---|---|---|---|---|---|---|\n${each.join("\n")}\n`,
);
console.log(lines.join("\n"));
