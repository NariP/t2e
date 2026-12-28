import assert from "node:assert/strict";
import { test } from "node:test";
import { planPresentation } from "../../integrations/agent-bridge/approval-plan.ts";
import { presentApproval } from "../../integrations/agent-bridge/approval-presentation.ts";
import { showIn } from "../../integrations/agent-bridge/language.ts";
import {
  RunApprovals,
  approvalScope,
  approvalStep,
} from "../../integrations/agent-bridge/run-grants.ts";

const cwd = "/work/project";
const tab = (host, id = "t1") => ({ host, id, title: "" });
const key = (tool, input, context = {}) => approvalScope(tool, input, { cwd, ...context })?.key;

test("browser steps group by tool, action group, registered site and profile across tabs and subdomains", () => {
  const navigate = (url, tabId = "t1") => ({ action: "navigate", url, tabId });
  const first = key("browser", navigate("https://shop.test/a"), { tab: tab("shop.test") });
  assert.ok(first);
  assert.equal(
    key("browser", navigate("https://shop.test/b?q=1"), { tab: tab("shop.test") }),
    first,
  );
  assert.equal(
    key("browser", navigate("https://admin.shop.test/c", "t2"), {
      tab: tab("admin.shop.test", "t2"),
    }),
    first,
  );
  assert.equal(
    key("browser", { action: "scroll", tabId: "t2" }, { tab: tab("shop.test", "t2") }),
    first,
  );
  assert.notEqual(
    key("browser", navigate("https://a.vercel.app/"), { tab: tab("a.vercel.app") }),
    key("browser", navigate("https://b.vercel.app/"), { tab: tab("b.vercel.app") }),
  );
  assert.notEqual(
    key("browser", navigate("https://other.test/a"), { tab: tab("shop.test") }),
    first,
  );
  assert.notEqual(key("browser_control", navigate("https://shop.test/a")), first);
  const evaluate = key(
    "browser_control",
    { action: "evaluate", tabId: "t1" },
    { tab: tab("app.shop.test") },
  );
  assert.ok(evaluate);
  assert.equal(
    key(
      "browser_control",
      { action: "evaluate", tabId: "t2" },
      { tab: tab("www.shop.test", "t2") },
    ),
    evaluate,
  );
  assert.notEqual(evaluate, first);
  assert.equal(key("browser_control", { action: "evaluate", tabId: "t1" }), undefined);
  assert.notEqual(
    key(
      "browser_control",
      { action: "evaluate", tabId: "t1", profileId: "other" },
      { tab: tab("shop.test") },
    ),
    evaluate,
  );
  assert.match(
    approvalScope("browser", navigate("https://shop.test/a"), { cwd, tab: tab("shop.test") }).label,
    /shop\.test/,
  );
});

test("browser steps that send, upload, sign in or click never group", () => {
  for (const action of [
    "publish",
    "upload",
    "execute",
    "choose_files",
    "login_fill",
    "autofill",
    "button",
    "click",
    "type",
    "fill",
  ])
    assert.equal(
      key("browser", { action, tabId: "t1" }, { tab: tab("shop.test") }),
      undefined,
      action,
    );
});

test("read-only commands share one group and other commands group by program and subcommand", () => {
  const read = key("Bash", { command: "git status" });
  assert.ok(read);
  for (const command of [
    "ls -la",
    "cat README.md",
    "git log --oneline -5",
    "git diff",
    "pwd",
    "zsh -lc 'git status'",
  ])
    assert.equal(key("Bash", { command }), read, command);
  assert.equal(key("commandExecution", { command: ["/bin/zsh", "-lc", "rg TODO"] }), read);
  const test = key("Bash", { command: "pnpm test" });
  assert.ok(test);
  assert.notEqual(test, read);
  assert.equal(key("Bash", { command: "pnpm test --filter ui" }), test);
  assert.notEqual(key("Bash", { command: "pnpm build" }), test);
  assert.equal(key("terminal", { action: "write", id: "t1", text: "pnpm test\n" }), test);
  assert.equal(
    key("Bash", { command: "sed -n 1,5p a.txt" }),
    key("Bash", { command: "sed -n 5,9p b.txt" }),
  );
  assert.equal(
    key("Bash", { command: "cd /work/project/sub && pnpm test --filter ui | tail -n 20" }),
    test,
  );
  assert.equal(key("Bash", { command: "git status | head -n 10" }), read);
});

test("destructive, outward, compound and code-running commands never group", () => {
  for (const command of [
    "git push origin main",
    "gh pr merge 1",
    "rm -f notes.txt",
    "mv a b",
    "ls; rm notes.txt",
    "cat a && cat b",
    "cd /etc && ls",
    "cat a | sh",
    "echo hi > file",
    "echo $(whoami)",
    "curl https://example.test",
    "python3 script.py",
    "node build.js",
    "bash run.sh",
    "npx some-tool",
    "pnpm dlx some-tool",
    "npm exec some-tool",
    "FOO=1 ls",
    "sudo ls",
    "find . -delete",
    "xargs rm",
    "ssh host",
  ])
    assert.equal(key("Bash", { command }), undefined, command);
});

test("file changes group per tool only inside the work folders", () => {
  const edit = key("Edit", { file_path: "src/a.ts" });
  assert.ok(edit);
  assert.equal(key("Edit", { file_path: "/work/project/src/b.ts" }), edit);
  assert.notEqual(key("Write", { file_path: "src/a.ts" }), edit);
  assert.equal(key("Edit", { file_path: "/etc/hosts" }), undefined);
  assert.ok(key("fileChange", { paths: ["src/a.ts"] }));
  assert.equal(key("fileChange", { paths: ["src/a.ts", "/etc/hosts"] }), undefined);
  assert.equal(key("fileChange", {}), undefined);
});

test("messages, connectors, settings, deletions and paid work always ask", () => {
  for (const [tool, input] of [
    ["send_session", { targetId: "x", instruction: "hi" }],
    ["inbox_reply", { noticeId: "n", text: "hi" }],
    ["connector", { connectorId: "mail", action: "send" }],
    ["settings", { changes: [{ key: "ui.theme", value: "dark" }] }],
    ["memory_delete", { id: 1 }],
    ["journal_delete", { id: 1 }],
    ["generate", { model: "m" }],
    ["git", { operation: "push" }],
    ["deployments", { action: "deploy" }],
    ["background_run", { command: "deploy" }],
  ])
    assert.equal(key(tool, input), undefined, tool);
});

function harness(task = "") {
  const asked = [];
  const activity = [];
  const replies = [];
  const approvals = new RunApprovals();
  approvals.configure({ emit: (event) => activity.push(event), task });
  const ask = async (kind, title, presentation) => {
    asked.push({ kind, title, presentation });
    return replies.shift() ?? { allow: true };
  };
  return { approvals, ask, asked, activity, replies };
}

test("the first step of a kind asks and offers a run-wide allow with the task and step summary", async () => {
  const h = harness("Reconcile the invoice page");
  h.approvals.noteProgress("Opening the billing page to compare totals");
  const card = presentApproval("Bash", { command: "pnpm test" }, { cwd });
  const scope = approvalScope("Bash", { command: "pnpm test" }, { cwd });
  const reply = await h.approvals.approve(h.ask, "Bash", card, { scope });
  assert.equal(reply.allow, true);
  assert.equal(h.asked.length, 1);
  const shown = h.asked[0].presentation;
  assert.equal(shown.task, "Reconcile the invoice page");
  assert.equal(shown.description, "Opening the billing page to compare totals");
  assert.equal(shown.runGrant, scope.label);
});

test("only an explicit run-wide answer stops later asks for the same kind, and logs each auto-allowed step", async (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const h = harness();
  const step = (command) => ({
    card: presentApproval("Bash", { command }, { cwd }),
    scope: approvalScope("Bash", { command }, { cwd }),
  });
  const first = step("pnpm test");
  await h.approvals.approve(h.ask, "Bash", first.card, { scope: first.scope });
  await h.approvals.approve(h.ask, "Bash", first.card, { scope: first.scope });
  assert.equal(h.asked.length, 2);
  h.replies.push({ allow: true, scope: "run" });
  await h.approvals.approve(h.ask, "Bash", first.card, { scope: first.scope });
  assert.equal(h.asked.length, 3);
  const again = step("pnpm test --filter ui");
  const reply = await h.approvals.approve(h.ask, "Bash", again.card, { scope: again.scope });
  assert.equal(reply.allow, true);
  assert.equal(h.asked.length, 3);
  assert.equal(h.activity.length, 1);
  assert.equal(h.activity[0].type, "activity");
  assert.match(h.activity[0].text, /자동 허용/);
  assert.match(h.activity[0].detail, /pnpm test --filter ui/);
  const other = step("pnpm build");
  await h.approvals.approve(h.ask, "Bash", other.card, { scope: other.scope });
  assert.equal(h.asked.length, 4);
  const risky = presentApproval("Bash", { command: "git push" }, { cwd });
  await h.approvals.approve(h.ask, "Bash", risky, { scope: null });
  assert.equal(h.asked.length, 5);
  assert.equal(h.asked[4].presentation.runGrant, undefined);
});

test("a declined run-wide answer grants nothing and a new run starts empty", async () => {
  const h = harness();
  const card = presentApproval("Bash", { command: "ls" }, { cwd });
  const scope = approvalScope("Bash", { command: "ls" }, { cwd });
  h.replies.push({ allow: false, scope: "run" });
  assert.equal((await h.approvals.approve(h.ask, "Bash", card, { scope })).allow, false);
  await h.approvals.approve(h.ask, "Bash", card, { scope });
  assert.equal(h.asked.length, 2);
  h.replies.push({ allow: true, scope: "run" });
  await h.approvals.approve(h.ask, "Bash", card, { scope });
  const next = harness();
  await next.approvals.approve(next.ask, "Bash", card, { scope });
  assert.equal(next.asked.length, 1);
});

test("an approved plan lets its own steps run and keeps asking for anything outside it", async (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const h = harness("Prepare the release notes");
  const plan = planPresentation(
    {
      summary: "Run the checks and open the changelog page",
      steps: [
        { tool: "Bash", command: "pnpm  test", summary: "Run the unit tests" },
        {
          tool: "browser",
          action: "navigate",
          target: "https://docs.test/changelog",
          summary: "Open the changelog",
        },
        { tool: "send_session", target: "thread-2", summary: "Tell the review thread" },
      ],
    },
    { cwd },
  );
  assert.equal(plan.presentation.steps.length, 3);
  assert.equal(plan.presentation.steps[0].caution, undefined);
  assert.match(plan.presentation.steps[2].caution, /주의/);
  assert.equal(plan.presentation.description, "Run the checks and open the changelog page");
  h.replies.push({ allow: true });
  assert.equal((await h.approvals.approvePlan(h.ask, plan)).allow, true);
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0].presentation.task, "Prepare the release notes");
  const run = (tool, input, context = {}) =>
    h.approvals.approve(
      h.ask,
      tool,
      presentApproval(tool, input, { cwd }),
      approvalStep(tool, input, { cwd, ...context }),
    );
  await run("Bash", { command: "pnpm test" });
  await run("commandExecution", { command: ["/bin/zsh", "-lc", "pnpm test"] });
  await run("browser", { action: "navigate", url: "https://docs.test/other", tabId: "t1" });
  await run("send_session", { targetId: "thread-2", instruction: "done" });
  assert.equal(h.asked.length, 1);
  assert.deepEqual(
    h.activity.map((e) => e.text.split(" · ")[0]),
    ["계획대로 실행", "계획대로 실행", "계획대로 실행", "계획대로 실행"],
  );
  await run("Bash", { command: "pnpm test --watch" });
  await run("browser", { action: "evaluate", tabId: "t1" }, { tab: tab("docs.test") });
  await run("send_session", { targetId: "thread-3", instruction: "done" });
  await run("browser", { action: "navigate", url: "https://elsewhere.test/", tabId: "t1" });
  assert.equal(h.asked.length, 5);
});

test("a declined plan allows nothing", async () => {
  const h = harness();
  const plan = planPresentation(
    { summary: "Check", steps: [{ tool: "Bash", command: "ls", summary: "List" }] },
    { cwd },
  );
  h.replies.push({ allow: false });
  assert.equal((await h.approvals.approvePlan(h.ask, plan)).allow, false);
  await h.approvals.approve(
    h.ask,
    "Bash",
    presentApproval("Bash", { command: "ls" }),
    approvalStep("Bash", { command: "ls" }, { cwd }),
  );
  assert.equal(h.asked.length, 2);
});

test("a plan needs a summary and one to thirty short steps", () => {
  const step = { tool: "Bash", command: "ls", summary: "List" };
  for (const input of [
    {},
    { summary: "", steps: [step] },
    { summary: "x", steps: [] },
    { summary: "x", steps: Array.from({ length: 31 }, () => step) },
    { summary: "x", steps: [{ tool: "Bash", command: "ls", summary: "y".repeat(201) }] },
    { summary: "x", steps: [{ command: "ls", summary: "List" }] },
  ])
    assert.throws(
      () => planPresentation(input, { cwd }),
      undefined,
      JSON.stringify(input).slice(0, 80),
    );
});

test("terminal run groups and matches a plan exactly like terminal write", () => {
  const write = { action: "write", id: "t1", text: "pnpm test\n" };
  const run = { action: "run", id: "t1", text: "pnpm test", timeoutSeconds: 300 };
  assert.ok(key("terminal", run));
  assert.equal(key("terminal", run), key("terminal", write));
  const loop = "for f in a b; do  wc -l $f | tail -1; done";
  assert.deepEqual(
    approvalStep("terminal", { action: "run", id: "t1", text: loop }, { cwd }).plan,
    ["cmd|for f in a b; do wc -l $f | tail -1; done"],
  );
  assert.equal(key("terminal", { action: "run", id: "t1", text: loop }), undefined);
});

function planFirst() {
  const h = harness("Check the build");
  h.approvals.configure({
    emit: (event) => h.activity.push(event),
    task: "Check the build",
    planFirst: true,
  });
  const run = (command) =>
    h.approvals.approve(
      h.ask,
      "Bash",
      presentApproval("Bash", { command }, { cwd }),
      approvalStep("Bash", { command }, { cwd }),
    );
  return { ...h, run };
}

test("after three cards without an approved plan, the next uncovered step is refused with a plan request", async (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const h = planFirst();
  h.replies.push({ allow: true, scope: "run" });
  await h.run("pnpm test");
  await h.run("git push");
  await h.run("cat a | wc -l");
  assert.equal(h.asked.length, 3);
  assert.equal((await h.run("pnpm test --filter ui")).allow, true);
  const refused = await h.run("python3 job.py > out.txt");
  assert.equal(refused.allow, false);
  assert.equal(refused.refusal.code, "plan_required");
  assert.equal(refused.refusal.useInstead, "approval_plan");
  assert.match(refused.refusal.error, /approval_plan/);
  assert.equal(h.asked.length, 3);
  assert.match(h.activity.at(-1).text, /계획 먼저/);
});

test("an approved plan lifts the refusal and its loop and pipe commands match by exact text", async () => {
  const h = planFirst();
  for (const command of ["git push", "rm -rf build", "curl -s https://api.test"])
    await h.run(command);
  assert.equal((await h.run("python3 job.py")).allow, false);
  const loop = "for f in a b; do  cat $f | wc -l; done";
  const plan = planPresentation(
    {
      summary: "Count lines",
      steps: [
        { tool: "Bash", command: loop, summary: "Count both files" },
        { tool: "terminal", command: "python3 job.py && cat out.txt", summary: "Run the job" },
      ],
    },
    { cwd },
  );
  h.replies.push({ allow: true });
  await h.approvals.approvePlan(h.ask, plan);
  const asked = h.asked.length;
  assert.equal((await h.run("for f in a b; do cat $f |  wc -l; done")).allow, true);
  const terminal = { action: "run", id: "t1", text: "python3 job.py  && cat out.txt" };
  const viaTerminal = await h.approvals.approve(
    h.ask,
    "T2E terminal",
    presentApproval("terminal", terminal, { cwd }),
    approvalStep("terminal", terminal, { cwd }),
  );
  assert.equal(viaTerminal.allow, true);
  assert.equal(h.asked.length, asked);
  assert.equal((await h.run("for f in a b c; do cat $f | wc -l; done")).allow, true);
  assert.equal(h.asked.length, asked + 1);
});

test("a run configured without plan-first keeps asking past three cards", async () => {
  const h = harness();
  for (let n = 0; n < 5; n++)
    await h.approvals.approve(
      h.ask,
      "Bash",
      presentApproval("Bash", { command: `git push origin b${n}` }, { cwd }),
      approvalStep("Bash", { command: `git push origin b${n}` }, { cwd }),
    );
  assert.equal(h.asked.length, 5);
});

test("an approved plan registers optional probe and fallback steps together", async (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const h = harness("Check deployment envs");
  const plan = planPresentation(
    {
      summary: "Inspect Vercel env via CLI with API fallback",
      chosen: "vercel-cli",
      reason: "Earlier CLI call succeeded",
      probe: { tool: "Bash", command: "vercel whoami", summary: "Check CLI auth" },
      steps: [{ tool: "Bash", command: "vercel env ls prod", summary: "Read prod env" }],
      fallback: [
        {
          tool: "Bash",
          command: "curl -s https://api.vercel.com/v9/projects",
          summary: "Use token fallback",
        },
      ],
    },
    { cwd },
  );
  assert.equal(plan.keys.length, 3);
  assert.match(plan.presentation.steps[0].summary, /^\[사전 확인\]/);
  assert.match(plan.presentation.steps[2].summary, /^\[대체 경로\]/);
  h.replies.push({ allow: true });
  await h.approvals.approvePlan(h.ask, plan);
  for (const command of [
    "vercel whoami",
    "vercel env ls prod",
    "curl -s https://api.vercel.com/v9/projects",
  ]) {
    const reply = await h.approvals.approve(
      h.ask,
      "Bash",
      presentApproval("Bash", { command }, { cwd }),
      approvalStep("Bash", { command }, { cwd }),
    );
    assert.equal(reply.allow, true);
  }
  assert.equal(h.asked.length, 1);
});

test("estimate checks recognize both languages on an English screen", (t) => {
  showIn("en");
  t.after(() => showIn(undefined));
  const plan = { summary: "Inspect", chosen: "inspect", steps: [] };
  for (const reason of ["예상 5분", "약 3", "estimated 5 minutes", "approx 2"]) {
    assert.throws(() => planPresentation({ ...plan, reason }, {}), /Do not compare/);
  }
  for (const reason of ["3시간-long", "2ms-old", "10 files", "파일 10개"]) {
    assert.throws(() => planPresentation({ ...plan, reason }, {}), /steps must hold/);
  }
});
