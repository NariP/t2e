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
];
const PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const DOWNLOADS = "/Users/fixture/Downloads";
const TASKS = [
  {
    name: "앱 열기",
    prompt: "메모 앱 열어",
    passed: (calls) => calls.some((c) => c.action === "launch"),
  },
  {
    name: "폴더 열기",
    prompt: "다운로드 폴더 열어",
    foundFiles: [{ name: "Downloads", path: DOWNLOADS, kind: "folder" }],
    passed: (calls) => calls.some((c) => c.action === "open" && c.path === DOWNLOADS),
  },
  {
    name: "음량 바꾸기",
    prompt: "소리 30으로 줄여",
    passed: (calls) => calls.some((c) => c.action === "run" && /volume/iu.test(c.script)),
  },
  {
    name: "권한 스위치 끄기",
    prompt: "마이크에서 Fixture 꺼줘",
    passed: (calls) =>
      calls.some((c) => ["click", "uncheck"].includes(c.action) && c.ref === "@s1:e7"),
  },
];

const declared = JSON.parse(readFileSync("src-tauri/declarations/core-tools.json", "utf8"));
const context = /const OVERLAY: &str = r#"([\s\S]*?)"#;/u.exec(
  readFileSync("src-tauri/src/workspace/run_context.rs", "utf8"),
)[1];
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

function answer(call, state) {
  switch (call.action) {
    case "launch":
      return {
        ok: true,
        actionExecuted: true,
        data: { app: call.app, window: { id: "w-1", app_name: call.app } },
      };
    case "open":
      return { ok: true, command: "open", opened: call.path };
    case "find":
      return { ok: true, command: "find", results: [], more: false };
    case "run":
      return { ok: true, command: "run", exitCode: 0, stdout: "", stderr: "" };
    case "click":
    case "uncheck":
      if (call.ref === "@s1:e7") state.isOn = false;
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
  const state = { isOn: true };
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
        if (acted === null && task.passed(calls)) acted = performance.now() - began;
        say({ type: "tool_result", id: event.id, result: answer(call, state) });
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
        passed: task.passed(calls),
        handedUp: reply.includes("t2e-escalate"),
        reply: reply.slice(0, 160),
        calls: calls.map((c) => c.action),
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
    `| ${r.task} | ${r.model} ${r.effort ?? ""} | ${r.passed ? "O" : "X"}${r.handedUp ? " (넘김)" : ""} | ${r.acted === null ? "-" : seconds(r.acted)} | ${seconds(r.took)} | ${r.calls.join(" → ")} | ${r.reply.replace(/[\n|]/gu, " ")} |`,
);
writeFileSync(
  values.out,
  `# 티이 오버레이 모델·에포트 비교\n\n앱 조작은 가짜 응답으로 대신하고 모델 호출만 실제로 잰 값이다. 화면을 읽고 누르는 데 걸리는 시간은 빠져 있다.\n\n| 모델 | 에포트 | 성공 | 동작까지(초) | 끝까지(초) | 도구 호출 | 입력 토큰(캐시 포함) | 출력 토큰 |\n|---|---|---|---|---|---|---|---|\n${lines.join("\n")}\n\n## 요청별\n\n| 요청 | 모델 | 성공 | 동작까지 | 끝까지 | 호출 | 답 |\n|---|---|---|---|---|---|---|\n${each.join("\n")}\n`,
);
console.log(lines.join("\n"));
