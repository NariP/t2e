import assert from "node:assert/strict";
import { test } from "node:test";
import { showIn } from "../../integrations/agent-bridge/language.ts";
import {
  approvalRule,
  classifyAppTool,
  classifyCodexRequest,
  classifyFileWrite,
  classifyShell,
} from "../../integrations/agent-bridge/risk.ts";

function both(t, read) {
  t.after(() => showIn(undefined));
  showIn("en");
  const en = read();
  showIn("ko");
  const ko = read();
  showIn(undefined);
  return { en, ko };
}

test("risk reasons on approval cards follow the display language", (t) => {
  const cases = [
    [
      () => classifyShell("git push origin main").reason,
      "Pushes to a remote repository.",
      "원격 저장소로 보내요",
    ],
    [
      () => classifyShell("git reset --hard HEAD").reason,
      "Discards changes for good.",
      "변경을 되돌릴 수 없게 버려요",
    ],
    [() => classifyShell("gh pr merge 3").reason, "Merges a pull request.", "PR을 머지해요"],
    [() => classifyShell("vercel deploy").reason, "Deploys.", "배포해요"],
    [() => classifyShell("sudo ls").reason, "Uses administrator rights.", "관리자 권한을 써요"],
    [
      () => classifyShell("rm -rf src", "/srv/fixture-project").reason,
      "Deletes a whole folder.",
      "폴더를 통째로 지워요",
    ],
    [
      () => classifyShell("rm -rf /etc/fixture", "/srv/fixture-project").reason,
      "Deletes a whole folder outside the work folder.",
      "작업 폴더 밖을 통째로 지워요",
    ],
    [
      () => classifyShell("curl -X POST https://example.invalid/x").reason,
      "Sends data to an outside server.",
      "외부 서버에 데이터를 보내요",
    ],
    [() => classifyAppTool("generate").reason, "Starts a paid generation.", "유료 생성이에요"],
    [() => classifyAppTool("memory_delete").reason, "Deletes a memory.", "기억을 지워요"],
    [
      () => classifyAppTool("settings", { changes: [{ key: "theme" }] }).reason,
      "Changes app settings.",
      "앱 설정을 바꿔요",
    ],
    [
      () => classifyAppTool("browser", { action: "evaluate" }).reason,
      "Runs an arbitrary script on the page.",
      "페이지에서 임의 스크립트를 실행해요",
    ],
    [
      () => classifyAppTool("browser", { action: "publish" }).reason,
      "Publishes externally.",
      "외부에 게시해요",
    ],
    [
      () => classifyAppTool("deployments", { action: "promote" }).reason,
      "Changes a deployment or the production environment.",
      "배포나 운영 환경을 바꿔요",
    ],
    [
      () => classifyAppTool("google_calendar", { action: "delete" }).reason,
      "Deletes a calendar event.",
      "일정을 지워요",
    ],
    [
      () => classifyAppTool("script_run", { name: "missing" }).reason,
      "The script isn't registered.",
      "등록되지 않은 스크립트예요",
    ],
    [
      () => classifyFileWrite("/etc/fixture.txt", "/srv/fixture-project").reason,
      "Changes a file outside the work folder.",
      "작업 폴더 밖의 파일을 바꿔요",
    ],
    [
      () => classifyCodexRequest("item/fileChange/requestApproval", {}).reason,
      "Couldn't tell which files it changes.",
      "바꾸는 파일을 확인할 수 없어요",
    ],
    [
      () => classifyCodexRequest("unknown/request", {}).reason,
      "This request can't be checked.",
      "확인할 수 없는 요청이에요",
    ],
  ];
  for (const [read, en, ko] of cases) assert.deepEqual(both(t, read), { en, ko });
});

test("approval card titles and target labels follow the display language", (t) => {
  assert.deepEqual(
    both(t, () => approvalRule("Bash", "")),
    {
      en: {
        title: "Run a terminal command",
        targets: { id: "Terminal", cwd: "Work folder" },
        content: { command: "command", text: "command", input: "command" },
      },
      ko: {
        title: "터미널 명령 실행",
        targets: { id: "터미널", cwd: "작업 폴더" },
        content: { command: "command", text: "command", input: "command" },
      },
    },
  );
  assert.deepEqual(
    both(t, () => approvalRule("Edit", "").labels),
    {
      en: { old_string: "Before", new_string: "After", content: "File contents", diff: "Changes" },
      ko: { old_string: "변경 전", new_string: "변경 후", content: "파일 내용", diff: "변경 내용" },
    },
  );
  assert.deepEqual(
    both(t, () => approvalRule("browser", "evaluate").title),
    { en: "Run a script on a web page", ko: "웹페이지에서 스크립트 실행" },
  );
  assert.deepEqual(
    both(t, () => approvalRule("browser", "hover")),
    {
      en: { title: "Run a browser action", targets: { action: "Action" }, tab: true },
      ko: { title: "브라우저 작업 실행", targets: { action: "작업" }, tab: true },
    },
  );
  assert.deepEqual(
    both(t, () => approvalRule("generate", "")),
    {
      en: { title: "Generate paid content", targets: { model: "Model", provider: "Runner" } },
      ko: { title: "유료 콘텐츠 생성", targets: { model: "모델", provider: "실행기" } },
    },
  );
  assert.equal(approvalRule("unknown_tool", ""), undefined);
});

test("approval presentation labels, masks and the default reason follow the display language", async (t) => {
  const { presentApproval } = await import(
    "../../integrations/agent-bridge/approval-presentation.ts"
  );
  const card = () =>
    presentApproval(
      "browser_control",
      { action: "evaluate", script: "1", password: "private-fixture", amount: 3 },
      { tab: { host: "safe.test", title: "Home" }, summary: "token=abc123" },
    );
  const { en, ko } = both(t, card);
  assert.deepEqual(en.targets, [
    { label: "Site", value: "safe.test" },
    { label: "Tab title", value: "Home" },
  ]);
  assert.deepEqual(ko.targets, [
    { label: "사이트", value: "safe.test" },
    { label: "탭 제목", value: "Home" },
  ]);
  assert.equal(en.reason, "This is set to ask before running.");
  assert.equal(ko.reason, "실행 전에 승인을 받도록 설정돼 있어요.");
  assert.equal(en.description, "token=[hidden]");
  assert.equal(ko.description, "token=[가림]");
  assert.deepEqual(
    en.blocks.map((b) => [b.label, b.body]),
    [
      ["action", "evaluate"],
      ["Code to run", "1"],
      ["password", "[hidden]"],
      ["Amount", "3"],
    ],
  );
  assert.deepEqual(
    ko.blocks.map((b) => [b.label, b.body]),
    [
      ["action", "evaluate"],
      ["실행할 코드", "1"],
      ["password", "[가림]"],
      ["금액", "3"],
    ],
  );
  const command = both(t, () =>
    presentApproval("Bash", { command: "ls", note: "x" }).blocks.map((b) => b.label),
  );
  assert.deepEqual(command, { en: ["Command to run", "note"], ko: ["실행할 명령", "note"] });
  const message = both(t, () => presentApproval("send_session", { text: "hi" }).blocks[0].label);
  assert.deepEqual(message, { en: "Message to send", ko: "보낼 내용" });
  const unnamed = both(t, () => presentApproval("external_tool", "raw").blocks[0].label);
  assert.deepEqual(unnamed, { en: "Input", ko: "입력" });
});

test("the plan approval card follows the display language and its refusals to the model are English", async (t) => {
  const { planPresentation, proposePlan } = await import(
    "../../integrations/agent-bridge/approval-plan.ts"
  );
  const raw = {
    summary: "Ship the fix",
    options: ["cli", "browser"],
    chosen: "cli",
    reason: "The CLI is already signed in",
    evidenceBasis: "run_evidence:deploy",
    probe: { tool: "Bash", command: "git status", summary: "Check the tree" },
    steps: [{ tool: "send_session", target: "thread-2", summary: "Tell the reviewer" }],
    fallback: [{ tool: "Bash", command: "git push", summary: "Push" }],
  };
  const { en, ko } = both(
    t,
    () => planPresentation(raw, { cwd: "/srv/fixture-project" }).presentation,
  );
  assert.equal(en.title, "Approve the task plan");
  assert.equal(ko.title, "작업 계획 승인");
  assert.equal(
    en.reason,
    "The CLI is already signed in · Steps that match the plan are not asked again during this run. Steps outside the plan are asked separately.",
  );
  assert.equal(
    ko.reason,
    "The CLI is already signed in · 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
  );
  assert.deepEqual(en.targets, [
    { label: "Steps", value: "3" },
    { label: "Approach", value: "cli" },
    { label: "Basis", value: "run_evidence:deploy" },
    { label: "Steps to watch", value: "2" },
  ]);
  assert.deepEqual(ko.targets, [
    { label: "단계", value: "3개" },
    { label: "방법", value: "cli" },
    { label: "판단 근거", value: "run_evidence:deploy" },
    { label: "주의 단계", value: "2개" },
  ]);
  assert.deepEqual(en.blocks, [
    { kind: "message", label: "Options compared", body: "1. cli\n2. browser" },
  ]);
  assert.equal(ko.blocks[0].label, "비교한 후보");
  assert.deepEqual(
    en.steps.map((s) => [s.summary, s.caution]),
    [
      ["[Check first] Check the tree", undefined],
      ["Tell the reviewer", "Caution: Sends to another chat."],
      ["[Fallback] Push", "Caution: Pushes to a remote repository."],
    ],
  );
  assert.deepEqual(
    ko.steps.map((s) => [s.summary, s.caution]),
    [
      ["[사전 확인] Check the tree", undefined],
      ["Tell the reviewer", "주의: 다른 대화로 보내요"],
      ["[대체 경로] Push", "주의: 원격 저장소로 보내요"],
    ],
  );
  const plain = both(
    t,
    () => planPresentation({ summary: "s", steps: raw.steps }, {}).presentation.reason,
  );
  assert.deepEqual(plain, {
    en: "Approve the planned steps at once. Steps that match the plan are not asked again during this run. Steps outside the plan are asked separately.",
    ko: "계획한 단계를 한 번에 승인해요. 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
  });
  showIn("ko");
  const refusals = [
    await proposePlan({}, { readOnly: true }, async () => ({ allow: true })),
    await proposePlan({ steps: [] }, {}, async () => ({ allow: true })),
    await proposePlan({ summary: "s", steps: [{ summary: "x" }] }, {}, async () => ({
      allow: true,
    })),
    await proposePlan(
      { summary: "s", options: ["a"], reason: "r", steps: raw.steps },
      {},
      async () => ({ allow: true }),
    ),
    await proposePlan({ summary: "s", chosen: "a", steps: raw.steps }, {}, async () => ({
      allow: true,
    })),
    await proposePlan({ summary: "s", steps: raw.steps }, {}, async () => ({ allow: false })),
    await proposePlan(
      { summary: "s", steps: raw.steps },
      { permissionMode: "bypass" },
      async () => ({ allow: true }),
    ),
    await proposePlan({ summary: "s", steps: raw.steps }, {}, async () => ({ allow: true })),
  ];
  for (const reply of refusals) {
    const said = reply.error ?? reply.note;
    assert.ok(said, JSON.stringify(reply));
    assert.doesNotMatch(said, /[가-힣]/u, said);
  }
  assert.equal(refusals[1].error, "summary is required.");
});

test("run grant labels and approval activity lines follow the display language", async (t) => {
  const { approvalScope, RunApprovals, PLAN_FIRST } = await import(
    "../../integrations/agent-bridge/run-grants.ts"
  );
  const cwd = "/srv/fixture-project";
  const labels = () => [
    approvalScope("Bash", { command: "ls -la" }, { cwd }).label,
    approvalScope("Bash", { command: "jq ." }, { cwd }).label,
    approvalScope("Bash", { command: "pnpm test" }, { cwd }).label,
    approvalScope("Edit", { file_path: "a.txt" }, { cwd }).label,
    approvalScope("terminal", { action: "open" }, { cwd }).label,
    approvalScope("terminal", { action: "close" }, { cwd }).label,
    approvalScope(
      "browser",
      { action: "scroll", tabId: "t1" },
      { cwd, tab: { host: "docs.test", id: "t1" } },
    ).label,
    approvalScope(
      "browser",
      { action: "evaluate", tabId: "t1" },
      { cwd, tab: { host: "docs.test", id: "t1" } },
    ).label,
    approvalScope(
      "browser",
      { action: "sound", tabId: "t1" },
      { cwd, tab: { host: "docs.test", id: "t1" } },
    ).label,
  ];
  assert.deepEqual(both(t, labels), {
    en: [
      "Read commands (git status, ls, cat and similar)",
      "jq commands",
      "pnpm test commands",
      "File changes in the work folder",
      "Open a terminal",
      "Close a terminal",
      "Browse pages on docs.test",
      "Run scripts on docs.test",
      "Turn sound on or off on docs.test",
    ],
    ko: [
      "읽기 명령(git status·ls·cat 등)",
      "jq 명령",
      "pnpm test 명령",
      "작업 폴더 안 파일 변경",
      "터미널 열기",
      "터미널 닫기",
      "docs.test 웹페이지 탐색",
      "docs.test 웹페이지에서 스크립트 실행",
      "docs.test 소리 켜고 끄기",
    ],
  });
  assert.doesNotMatch(PLAN_FIRST.error, /[가-힣]/u);
  assert.match(PLAN_FIRST.error, /approval_plan/);
  const lines = async () => {
    const activity = [];
    const approvals = new RunApprovals();
    approvals.configure({ emit: (e) => activity.push(e.text), planFirst: true });
    const card = { title: "Card", targets: [], blocks: [] };
    const step = { scope: { key: "k", label: "l" }, plan: ["cmd|x"] };
    await approvals.approvePlan(async () => ({ allow: true }), {
      presentation: card,
      keys: ["cmd|x"],
    });
    await approvals.approve(async () => ({ allow: true }), "Card", card, step);
    await approvals.approve(async () => ({ allow: true, scope: "run" }), "Card", card, {
      scope: step.scope,
      plan: ["cmd|y"],
    });
    await approvals.approve(async () => ({ allow: true }), "Card", card, {
      scope: step.scope,
      plan: ["cmd|z"],
    });
    const fresh = new RunApprovals();
    fresh.configure({ emit: (e) => activity.push(e.text), planFirst: true });
    for (let i = 0; i < 4; i += 1)
      await fresh.approve(async () => ({ allow: true }), "Card", card, { scope: null, plan: null });
    return activity;
  };
  t.after(() => showIn(undefined));
  showIn("en");
  assert.deepEqual(await lines(), [
    "Ran as planned · Card",
    "Allowed automatically · Card",
    "Plan first · Card",
  ]);
  showIn("ko");
  assert.deepEqual(await lines(), ["계획대로 실행 · Card", "자동 허용 · Card", "계획 먼저 · Card"]);
});

test("verifier caveats follow the display language, its nudges to the model are English, and a file change is known by its code", async (t) => {
  const { createOutcomeVerifier } = await import(
    "../../integrations/agent-bridge/outcome-verifier.ts"
  );
  const { taskOutcome } = await import("../../integrations/agent-bridge/task-outcome.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const done = {
    status: "completed",
    summary: "s",
    evidence: ["e"],
    remaining: [],
    evidenceKind: "direct",
    basis: "b",
  };
  const dir = mkdtempSync(join(tmpdir(), "t2e-language-cut-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "render"));
  writeFileSync(
    join(dir, "render", "sentence_timing.json"),
    JSON.stringify([{ cutId: "c1", speechDuration: 4.2 }]),
  );
  writeFileSync(
    join(dir, "render", "timeline.json"),
    JSON.stringify({ cuts: [{ cutId: "c1", duration: 3.1 }] }),
  );
  const outcomes = (lineText) => {
    const bot = createOutcomeVerifier();
    bot.configure({ botChat: true, prompt: "status?" });
    const inferred = bot.verify(taskOutcome(done)).outcome.caveats[0];
    const preview = createOutcomeVerifier();
    preview.configure({ botTask: true, prompt: "Start preview" });
    preview.observeEvent({ type: "app_tool", action: "dev_servers", args: { action: "start" } });
    const nudge = preview.verify(taskOutcome(done)).error;
    const browser = preview.verify(taskOutcome(done)).outcome.caveats[0];
    const pushed = createOutcomeVerifier();
    pushed.configure({ botTask: true, prompt: "Deploy" });
    pushed.observeEvent({ type: "app_tool", action: "git", args: { operation: "push" } });
    const readback = [
      pushed.verify(taskOutcome(done)).error,
      pushed.verify(taskOutcome(done)).outcome.caveats[0],
    ];
    const limited = createOutcomeVerifier();
    limited.configure({ botTask: true, prompt: "Deploy" });
    limited.observeEvent({ type: "app_tool", action: "git", args: { operation: "push" } });
    limited.observeToolResult({ error: "API rate limit 429" });
    const skipped = limited.verify(taskOutcome(done)).outcome.caveats[0];
    const cut = createOutcomeVerifier();
    cut.configure({ botTask: true, cwd: dir, prompt: "Render" });
    cut.observeEvent({ type: "activity", kind: "file_change", text: lineText, detail: "{}" });
    const cutNudge = cut.verify(taskOutcome(done)).error;
    const cutCaveat = cut.verify(taskOutcome(done)).outcome.caveats[0];
    return { inferred, nudge, browser, readback, skipped, cutNudge, cutCaveat };
  };
  t.after(() => showIn(undefined));
  showIn("en");
  const en = outcomes("File change");
  showIn("ko");
  const ko = outcomes("파일 변경");
  assert.equal(
    en.inferred,
    "Marked as inferred from earlier context and memory because no lookup tool was called this turn.",
  );
  assert.equal(
    ko.inferred,
    "이번 턴에 직접 조회 도구를 호출하지 않아 이전 맥락·기억 기반 추정으로 표기됨",
  );
  assert.equal(en.browser, "The live page was not checked in a browser.");
  assert.equal(ko.browser, "브라우저 실화면 미검증");
  assert.equal(en.readback[1], "The state after the change was not rechecked.");
  assert.equal(ko.readback[1], "변경 후 상태 재조회 미확인");
  assert.equal(en.skipped, "Skipped the recheck after the change because of a rate limit.");
  assert.equal(ko.skipped, "호출 한도로 변경 후 재조회 생략");
  assert.equal(
    en.cutCaveat,
    "Cut c1 is 3.10s long, shorter than its 4.20s of speech, so the audio is cut off.",
  );
  assert.equal(ko.cutCaveat, "컷 c1 할당 길이(3.10s)가 대사 길이(4.20s)보다 짧아 오디오가 잘림");
  for (const said of [
    en.nudge,
    ko.nudge,
    en.readback[0],
    ko.readback[0],
    en.cutNudge,
    ko.cutNudge,
  ]) {
    assert.ok(said);
    assert.doesNotMatch(said, /[가-힣]/u, said);
  }
  assert.equal(en.nudge, ko.nudge);
  assert.match(ko.cutNudge, /c1/);
});

test("claude refusals that only the model reads stay English in a Korean display", async (t) => {
  const { launch } = await import("./fixtures/scripted-run.mjs");
  const run = launch(t, {
    reply: "allow",
    config: { botChat: true, language: "ko" },
    steps: [{ tool: { tool_name: "Bash", input: { command: "ls" } } }],
  });
  await run.done();
  const answer = run.records().find((r) => r.tool === "Bash").answer;
  assert.equal(answer.behavior, "deny");
  assert.equal(
    answer.message,
    "A bot chat does not change files or run commands. Assign the work to a project with bot_run.",
  );
});

test("activity lines from waits, memory edits, connector checks and Gemini tools follow the display language", async (t) => {
  const { waitForRecheck } = await import("../../integrations/agent-bridge/task-wait.ts");
  const { memoryActivity } = await import("../../integrations/agent-bridge/app-tools.ts");
  const { answerElicitation } = await import(
    "../../integrations/agent-bridge/codex-elicitation.ts"
  );
  const { geminiEvents } = await import("../../integrations/agent-bridge/gemini.ts");
  const read = async () => {
    const lines = [];
    const stop = new AbortController();
    const waited = await waitForRecheck(
      { seconds: 5, reason: "page loads" },
      stop.signal,
      (event) => {
        lines.push(event.text);
        stop.abort();
      },
    );
    const titles = [];
    const ask = async (_kind, title) => {
      titles.push(title);
      return { allow: false };
    };
    await answerElicitation(ask, { message: "m", mode: "url", url: "https://example.invalid" });
    await answerElicitation(ask, {
      serverName: "files",
      message: "m",
      _meta: { codex_approval_kind: "mcp_tool_call" },
    });
    const state = {};
    const tool = geminiEvents(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "tool", step_index: 1, state: "ACTIVE", tool_info: {} },
      }),
      state,
    );
    const failed = geminiEvents(
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_type: "tool",
          step_index: 1,
          state: "DONE",
          tool_name: "x",
          tool_info: { error: { message: "boom" } },
        },
      }),
      state,
    );
    return {
      wait: lines[0],
      cancelled: waited.error,
      memory: memoryActivity({ add: ["x"] }).text,
      titles,
      gemini: [...tool, ...failed].filter((e) => e.type === "activity").map((e) => e.text),
    };
  };
  t.after(() => showIn(undefined));
  showIn("en");
  const en = await read();
  showIn("ko");
  const ko = await read();
  assert.equal(en.wait, "Rechecking in 5s…");
  assert.equal(ko.wait, "5초 뒤 재확인 대기");
  assert.equal(en.memory, "Memory updated");
  assert.equal(ko.memory, "기억 고침");
  assert.deepEqual(en.titles, [
    "Connector confirmation request",
    "Approve the files connector run",
  ]);
  assert.deepEqual(ko.titles, ["커넥터 확인 요청", "files 커넥터 실행 승인"]);
  assert.ok(
    en.gemini.includes("Tool") && en.gemini.includes("Tool error"),
    JSON.stringify(en.gemini),
  );
  assert.ok(
    ko.gemini.includes("도구") && ko.gemini.includes("도구 오류"),
    JSON.stringify(ko.gemini),
  );
  for (const said of [en.cancelled, ko.cancelled]) assert.doesNotMatch(said, /[가-힣]/u);
});

test("errors and notes that only the model reads stay English in a Korean display", async (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const { waitForRecheck, newWaitBudget } = await import(
    "../../integrations/agent-bridge/task-wait.ts"
  );
  const { browserEnvironmentError, toolHelp, offer } = await import(
    "../../integrations/agent-bridge/app-tools.ts"
  );
  const { questionHook } = await import("../../integrations/agent-bridge/claude-questions.ts");
  const { answerToolQuestion } = await import("../../integrations/agent-bridge/tool-question.ts");
  const { taggedBrowserHook } = await import("../../integrations/agent-bridge/chrome-routing.ts");
  const { attachmentText } = await import("../../integrations/agent-bridge/attachments.ts");
  const said = [];
  said.push(
    (await waitForRecheck({ seconds: 0, reason: "" }, new AbortController().signal, () => {}))
      .error,
  );
  const spent = { ...newWaitBudget(), calls: 99 };
  said.push(
    (
      await waitForRecheck(
        { seconds: 1, reason: "r" },
        new AbortController().signal,
        () => {},
        spent,
      )
    ).error,
  );
  said.push(browserEnvironmentError("chrome"));
  const hook = questionHook(async () => ({ allow: false }), new AbortController().signal);
  const denied = await hook({ tool_name: "AskUserQuestion", tool_input: { questions: [] } }, "id", {
    signal: new AbortController().signal,
  });
  said.push(JSON.stringify(denied));
  const chosen = await answerToolQuestion(
    {
      questionRequired: { question: "Which?", field: "org", choices: [{ label: "A", value: "a" }] },
    },
    {},
    async () => ({ allow: false }),
    async () => ({}),
  );
  said.push(JSON.stringify(chosen.result));
  const routed = await taggedBrowserHook({ org: "work" })({
    tool_name: "Bash",
    tool_input: { command: "open https://example.invalid" },
  });
  said.push(JSON.stringify(routed));
  said.push(
    attachmentText(
      "p",
      [{ name: "a.txt", path: "/tmp/a.txt", mime: "text/plain" }],
      "sent-separately",
    ),
  );
  offer(["help", "task_result"], [], false);
  said.push(toolHelp("task_result").instructions);
  for (const line of said) {
    assert.ok(line, JSON.stringify(said));
    assert.doesNotMatch(line, /[가-힣]/u, line);
  }
});

test("GitHub risk reasons follow the display language", (t) => {
  const cases = [
    ["gh repo delete", "Deletes from GitHub.", "GitHub에서 지워요"],
    ["gh secret set", "Changes a GitHub secret.", "GitHub 비밀 값을 바꿔요"],
    ["gh release create", "Applies changes to GitHub.", "GitHub에 반영해요"],
  ];
  const { en, ko } = both(t, () => cases.map(([command]) => classifyShell(command).reason));
  assert.deepEqual(
    ko,
    cases.map((row) => row[2]),
  );
  assert.deepEqual(
    en,
    cases.map((row) => row[1]),
  );
});
