import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installDirect, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const plain = (value) => JSON.parse(JSON.stringify(value));
const asked = (app, command, op) =>
  app.backend.calls.some((c) => c.command === command && (!op || c.args.request?.op === op));
async function addonsAndBalancesRead(app) {
  await app.view.find(
    () => asked(app, "artifact_library", "list") && asked(app, "usage_balances"),
    "installed add-ons and balances asked for",
  );
  await app.backend.invoke("change_events_active");
  await new Promise((resolve) => setImmediate(resolve));
}

async function usagePage(app) {
  const view = app.view;
  await view.click("사용량");
  await view.find(
    () => view.doc.querySelector(".usage-history") && view.doc.querySelector(".subscription-card"),
    "usage page",
  );
  return view.doc.body;
}
async function chooseOption(view, label, option) {
  const h = ui(view);
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
}
function type(view, label, value) {
  const input = [...view.doc.querySelectorAll("label")]
    .find((el) => el.firstChild?.textContent.trim() === label)
    ?.querySelector("input");
  assert.ok(input, `${label} input`);
  ui(view).type(input, value);
}
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();

async function writeRunnerLogs(root) {
  const home = join(root, "runner-home");
  const claude = join(home, ".claude/projects/sample");
  const codex = join(home, ".codex/sessions/2026");
  await mkdir(claude, { recursive: true });
  await mkdir(codex, { recursive: true });
  const assistant = (session, request, id, usage) =>
    JSON.stringify({
      type: "assistant",
      timestamp: iso(0),
      sessionId: session,
      requestId: request,
      message: { id, model: "claude-sonnet-4-5", usage },
    });
  await writeFile(
    join(claude, "a.jsonl"),
    [
      assistant("app-session", "r1", "m1", { input_tokens: 1_000_000, output_tokens: 100_000 }),
      assistant("terminal-session", "r2", "m2", { input_tokens: 2_000_000, output_tokens: 0 }),
      "",
    ].join("\n"),
  );
  await writeFile(
    join(codex, "rollout.jsonl"),
    [
      { timestamp: iso(25), type: "session_meta", payload: { id: "codex-terminal" } },
      { timestamp: iso(25), type: "turn_context", payload: { model: "gpt-6-astra" } },
      {
        timestamp: iso(25),
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 100_000,
              cached_input_tokens: 0,
              output_tokens: 10_000,
            },
            last_token_usage: { input_tokens: 100_000 },
          },
        },
      },
      "",
    ]
      .map((row) => (typeof row === "string" ? row : JSON.stringify(row)))
      .join("\n"),
  );
}
function recordAppRun(root) {
  const db = new DatabaseSync(join(root, "workspace.sqlite3"), { timeout: 5000 });
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS usage_events(provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,session TEXT NOT NULL,model TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,usd REAL,PRIMARY KEY(provider,source,event))",
    );
    db.prepare(
      "INSERT INTO usage_events(provider,source,event,session,model,at,tokens,usd) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      "claude",
      "app",
      "app-session:claude-sonnet-4-5",
      "app-session",
      "claude-sonnet-4-5",
      Math.floor(Date.now() / 1000),
      1_100_000,
      4.5,
    );
  } finally {
    db.close();
  }
}

test("the usage page shows the last seven days of Claude Code and Codex tokens from local logs, split into what T2E ran and what was used directly, with the API price conversion", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await writeRunnerLogs(app.root);
  recordAppRun(app.root);
  const page = await usagePage(app);
  const view = app.view;
  const before = app.backend.calls.filter((c) => c.command === "get_usage").length;
  await view.click("사용량 새로고침");
  const split = await view.find(() => {
    const dl = page.querySelector('dl[aria-label="어디서 썼는지"]');
    return dl?.textContent.includes("$4.50") ? dl : null;
  }, "app and direct split");
  assert.ok(app.backend.calls.filter((c) => c.command === "get_usage").length > before);
  const rows = Object.fromEntries(
    [...split.querySelectorAll("div")].map((d) => [
      d.querySelector("dt").textContent,
      d.querySelector("dd").textContent.replace(/\s+/g, " ").trim(),
    ]),
  );
  assert.deepEqual(rows, {
    "티투이로 쓴 양": "$4.50 · 38% · 1.1M 토큰 · 요청 1회",
    "터미널 등에서 직접": "$7.50 · 2.1M 토큰 · 요청 2회",
  });
  assert.equal(page.querySelector(".chart-summary strong").textContent, "$12.00");
  await view.find(
    () =>
      [...page.querySelectorAll(".usage-card .metric")].every(
        (m) => m.firstChild.textContent !== "···",
      ) || null,
    "usage cards finished loading",
  );
  const cards = Object.fromEntries(
    [...page.querySelectorAll(".usage-card")].map((c) => [
      c.getAttribute("aria-label"),
      c.querySelector(".metric").firstChild.textContent,
    ]),
  );
  assert.deepEqual(cards, {
    "Claude Code 사용량 상세 보기": "$10.50",
    "Codex 사용량 상세 보기": "$0.00",
  });
  const bars = page.querySelectorAll('[role="img"][aria-label^="최근 7일"] .chart-day');
  assert.equal(bars.length, 7);
  assert.equal(bars[6].textContent, "오늘");
  const models = Object.fromEntries(
    [...page.querySelectorAll("tbody tr")].map((tr) => {
      const cells = [...tr.querySelectorAll("td")].map((td) => td.textContent);
      return [cells[0], cells.slice(1)];
    }),
  );
  assert.deepEqual(models, {
    "claude-sonnet-4-5": ["3M", "100K", "2", "$10.50"],
    "gpt-6-astra": ["100K", "10K", "1", "$1.50"],
  });
  assert.match(page.textContent, /확인한 로그 2개/);
});

const quotaDouble = `#!${process.execPath}
const args = process.argv.slice(2);
const reset = (h) => new Date(Date.UTC(2026, 11, 12, h)).toISOString();
if (args[0] === "usage") {
  process.stdout.write("Pro\\tFive hour\\t70%\\t" + reset(3) + "\\n");
  process.exit(0);
}
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (args[0] === "app-server") {
      if (msg.method === "initialize") out({ id: msg.id, result: {} });
      if (msg.method === "account/rateLimits/read")
        out({ id: msg.id, result: { rateLimits: {
          primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: Date.parse(reset(1)) / 1000 },
          secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Date.parse(reset(5)) / 1000 },
        } } });
    } else if (msg.type === "control_request") {
      const response = msg.request.subtype === "get_usage"
        ? { rate_limits_available: true, rate_limits: {
            five_hour: { utilization: 25, resets_at: reset(2) },
            seven_day: { utilization: 60, resets_at: reset(6) },
          } }
        : {};
      out({ type: "control_response", response: { request_id: msg.request_id, subtype: "success", response } });
    }
  }
});
`;

test("each subscription card asks the logged-in CLI for its limits and shows the remaining share and reset time, and refresh asks again", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const script = join(app.root, "quota-command");
  await writeFile(script, quotaDouble);
  await chmod(script, 0o755);
  const view = app.view;
  await usagePage(app);
  const card = (name) => view.doc.querySelector(`section[aria-label="${name} 구독 사용량"]`);
  const calls = (runner) =>
    app.backend.calls.filter((c) => c.command === "usage_refresh_quota" && c.args.runner === runner)
      .length;
  for (const [name, runner] of [
    ["Claude Code", "claude"],
    ["Codex", "codex"],
    ["Gemini", "gemini"],
  ]) {
    const before = calls(runner);
    await view.click(`${name} 사용량 새로고침`);
    await view.find(() => card(name).querySelector(".quota-window"), `${name} windows`);
    assert.equal(calls(runner), before + 1);
    assert.deepEqual(
      plain(app.backend.calls.filter((c) => c.command === "usage_refresh_quota").at(-1).args),
      { runner },
    );
  }
  const windows = (name) =>
    [...card(name).querySelectorAll(".quota-window")].map((w) => [
      w.querySelector(".quota-window-heading").textContent,
      w.querySelector(".quota-window-meta").textContent,
    ]);
  const at = (h) =>
    `${new Date(Date.UTC(2026, 11, 12, h)).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })} 초기화`;
  assert.deepEqual(windows("Claude Code"), [
    ["5시간75% 남음", `25% 사용${at(2)}`],
    ["7일40% 남음", `60% 사용${at(6)}`],
  ]);
  assert.deepEqual(windows("Codex"), [
    ["5시간90% 남음", `10% 사용${at(1)}`],
    ["7일60% 남음", `40% 사용${at(5)}`],
  ]);
  assert.deepEqual(windows("Gemini"), [["5시간70% 남음", `30% 사용${at(3)}`]]);
  for (const name of ["Claude Code", "Codex", "Gemini"])
    assert.ok(!card(name).querySelector('[role="alert"]'));
});

const connector = {
  manifest: {
    schemaVersion: 1,
    packageId: "4b1f0d2e-7a3c-4e9b-8c51-2d6f9a0b7e31",
    name: "Sample balance",
    version: "1.0.0",
    kind: "connector",
    baseUrl: "https://balance.example.invalid",
    actions: [{ id: "balance", title: "Read balance", operation: "read", path: "/account" }],
  },
  files: {},
};

test("a service balance can be recorded by hand, then linked to a read connector and read from it, and the link can be removed", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const created = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      bundle: connector,
      context: { organization: "personal" },
    },
  });
  const view = app.view;
  const page = await usagePage(app);
  await view.find(() => page.textContent.includes("API 서비스 사용량"), "unified usage card title");
  await view.find(() => page.textContent.includes("기록된 잔액이 없어요."), "empty balances");
  assert.ok(!page.querySelector('[role="combobox"][aria-label="잔액을 확인할 조직"]'));
  assert.ok(!page.querySelector(".provider-balances form"));
  await view.click("직접 추가하기");
  type(view, "서비스", "Sample Cloud");
  type(view, "금액", "12.5");
  type(view, "단위", "USD");
  await view.click("잔액 저장");
  const row = () =>
    [...page.querySelectorAll(".provider-balances li")].find((li) =>
      li.textContent.includes("Sample Cloud"),
    );
  await view.find(() => row()?.textContent.includes("12.5 USD"), "manual balance");
  assert.match(row().textContent, /Personal/);
  assert.match(row().textContent, /Sample Cloud · 12\.5 USD · 직접 기록/);
  assert.ok(!page.querySelector(".provider-balances form"));
  const balances = () => app.backend.calls.filter((c) => c.command === "usage_balances");
  assert.deepEqual(plain(balances().at(-1).args), {
    organization: "personal",
    action: { kind: "record", service: "Sample Cloud", value: "12.5", unit: "USD" },
  });

  await view.click("Sample Cloud 연결");
  await chooseOption(view, "잔액 커넥터", "Sample balance");
  await chooseOption(view, "조회 동작", "Read balance");
  const pointer = [...view.doc.querySelectorAll("label")]
    .find((el) => el.firstChild?.textContent.trim() === "금액 JSON 포인터")
    .querySelector("input");
  ui(view).type(pointer, "/account/balance");
  await view.click("조회 연결 저장");
  await view.find(() => row()?.textContent.includes("읽기 커넥터 연결됨"), "linked source");
  assert.deepEqual(plain(balances().at(-1).args), {
    organization: "personal",
    action: {
      kind: "connect",
      service: "Sample Cloud",
      binding: {
        connector: created.id,
        revision: created.revision,
        action: "balance",
        pointer: "/account/balance",
        account: null,
      },
    },
  });

  await view.click("잔액 조회");
  await view.find(() => row()?.textContent.includes("42.5 USD"), "balance read from connector");
  assert.deepEqual(plain(balances().at(-1).args), {
    organization: "personal",
    action: { kind: "refresh", service: "Sample Cloud" },
  });
  const sent = (await readFile(join(app.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    sent.map((c) => [c.method, c.url]),
    [["GET", "https://balance.example.invalid/account"]],
  );

  await view.click("조회 연결 해제");
  await view.find(() => row()?.textContent.includes("직접 기록"), "source removed");
  assert.match(row().textContent, /42\.5 USD/);
  assert.ok(
    ![...row().querySelectorAll("button")].some((b) => b.textContent.trim() === "잔액 조회"),
    "no read button without a linked source",
  );
  const view2 = await app.restart();
  await usagePage(app);
  await view2.find(
    () =>
      [...view2.doc.querySelectorAll(".provider-balances li")].some((li) =>
        /Sample Cloud · 42\.5 USD · 직접 기록/.test(li.textContent),
      ),
    "balance after restart",
  );
});

async function billingAddon() {
  const read = async (path) => JSON.parse(await readFile(join("addons/billing-console", path)));
  return {
    manifest: await read("artifact.json"),
    files: { "panels/balance.json": await read("panels/balance.json") },
  };
}

test("billing console reading appears only with the billing add-on, names only the services its pages declare, and saves the amount the paired Chrome sends", async (t) => {
  const selection = [];
  const app = await openApp(t, {
    language: "ko",
    sections: {
      organizations,
      onboarding: {
        runner: "codex",
        language: "ko",
        guideFinished: true,
        chrome: { personal: [{ id: "chrome-work", name: "Work Chrome" }] },
      },
    },
    commands: {
      billing_selection: (args) => {
        selection.push(args);
        return args.action.kind === "readChrome"
          ? { service: "Sample Billing", value: "17.25", unit: "USD" }
          : null;
      },
    },
  });
  let page = await usagePage(app);
  await addonsAndBalancesRead(app);
  assert.ok(!page.textContent.includes("Chrome 선택 금액 요청"), "no reader without the add-on");
  for (const name of ["OpenAI", "Anthropic"]) assert.ok(!page.textContent.includes(name));

  const addon = await billingAddon();
  const declared = [...new Set(addon.manifest.pages.map((p) => p.service))];
  addon.manifest.pages = [
    { service: "Sample Billing", host: "billing.example.invalid", paths: ["/overview"] },
  ];
  await installDirect(app, addon, "local:/synthetic/billing-console");
  let view = await app.restart();
  page = await usagePage(app);
  await addonsAndBalancesRead(app);
  assert.ok(
    !page.textContent.includes("Chrome 선택 금액 요청"),
    "an altered add-on is not trusted",
  );

  await installDirect(app, await billingAddon(), "local:/synthetic/billing-console-reviewed");
  view = await app.restart();
  page = await usagePage(app);
  await view.find(() => page.textContent.includes("Chrome 선택 금액 요청"), "billing reader");
  const hint = [...page.querySelectorAll("p")].find((p) => p.textContent.includes("결제 페이지("));
  assert.equal(
    hint.textContent,
    `이 애드온이 선언한 결제 페이지(${declared.join(", ")})에서 통화 기호와 금액 하나를 선택하세요.`,
  );

  await view.click("내장 브라우저의 선택 금액 읽기");
  await view.find(
    () =>
      page
        .querySelector('.provider-balances [role="alert"]')
        ?.textContent.includes("지원하는 결제 페이지를 여세요"),
    "no billing tab",
  );
  assert.deepEqual(selection, []);

  await chooseOption(view, "연결된 Chrome 프로필", "Work Chrome");
  await view.click("Chrome 선택 금액 요청");
  await view.find(() => page.textContent.includes("2분 안에"), "selection instructions");
  await view.click("선택 금액 확인");
  const result = await view.find(
    () => [...page.querySelectorAll("output")].find((o) => o.textContent.includes("17.25")),
    "selected amount",
  );
  assert.equal(result.textContent, "Sample Billing · 17.25 USD");
  assert.deepEqual(plain(selection), [
    { organization: "personal", action: { kind: "prepareChrome", profile: "chrome-work" } },
    { organization: "personal", action: { kind: "readChrome", profile: "chrome-work" } },
  ]);
  await view.click("이 금액 저장");
  await view.find(() => page.textContent.includes("서비스 잔액에 저장했어요."), "saved");
  assert.deepEqual(
    plain(app.backend.calls.filter((c) => c.command === "usage_balances").at(-1).args),
    {
      organization: "personal",
      action: { kind: "record", service: "Sample Billing", value: "17.25", unit: "USD" },
    },
  );
  const listed = await app.backend.invoke("usage_balances", {
    organization: "personal",
    action: { kind: "list" },
  });
  assert.deepEqual(listed, [
    { service: "Sample Billing", value: "17.25", unit: "USD", binding: null },
  ]);
});

test("balance connector account dropdown lists eligible accounts for the bound service instead of comparing against the connector UUID", async (t) => {
  const authConnector = {
    manifest: {
      schemaVersion: 1,
      packageId: "7a9b3c4d-1e2f-4a5b-8c6d-9e0f1a2b3c4d",
      name: "Auth balance",
      version: "1.0.0",
      kind: "connector",
      requiresAuth: true,
      baseUrl: "https://auth-balance.example.invalid",
      actions: [{ id: "balance", title: "Read balance", operation: "read", path: "/account" }],
    },
    files: {},
  };
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const created = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      bundle: authConnector,
      context: { organization: "personal" },
    },
  });
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      ...organizations,
      accounts: [
        {
          id: "acc-sample",
          label: "Sample Cloud Key",
          service: "sample-cloud",
          owner: "personal",
          scope: ["personal"],
        },
        {
          id: "acc-other",
          label: "Other Service Key",
          service: "other-service",
          owner: "personal",
          scope: ["personal"],
        },
      ],
      connectorBindings: [
        {
          connectorId: created.id,
          organization: "personal",
          origin: "https://auth-balance.example.invalid",
          service: "sample-cloud",
        },
      ],
    },
  });
  const view = await app.restart();
  const page = await usagePage(app);
  await view.find(() => page.textContent.includes("기록된 잔액이 없어요."), "empty balances");
  await view.click("직접 추가하기");
  type(view, "서비스", "Sample Cloud");
  type(view, "금액", "10");
  type(view, "단위", "USD");
  await view.click("잔액 저장");
  await view.find(() => page.textContent.includes("Sample Cloud"), "saved balance");
  await view.click("Sample Cloud 연결");
  await chooseOption(view, "잔액 커넥터", "Auth balance");
  await chooseOption(view, "조회 동작", "Read balance");
  await chooseOption(view, "계정", "Sample Cloud Key");
  await view.click("조회 연결 저장");
  await view.find(() => page.textContent.includes("읽기 커넥터 연결됨"), "linked with account");
  const last = app.backend.calls.filter((c) => c.command === "usage_balances").at(-1);
  assert.equal(last.args.action.binding.account, "acc-sample");
});

test("the usage page lists per-profile breakdown alongside a separate terminal direct usage row", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations },
    commands: {
      get_usage: () => ({
        collectedAt: "2026-12-12T03:00:00.000Z",
        startDate: "2026-12-06",
        today: "2026-12-12",
        filesScanned: 3,
        warnings: [],
        claudeFound: true,
        codexFound: true,
        pricingDate: "2026-10-27",
        rows: [
          {
            date: "2026-12-12",
            provider: "claude",
            model: "claude-sonnet-4-5",
            tokens: { input: 1_500_000, cacheRead: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
            requests: 3,
            sessions: 2,
            estimatedUsd: 4.5,
            appTokens: {
              input: 1_000_000,
              cacheRead: 0,
              cacheWrite: 0,
              cacheWriteHour: 0,
              output: 0,
            },
            appRequests: 2,
            appUsd: 3.0,
          },
        ],
        profiles: [
          {
            key: "profile:prof_claude_work",
            kind: "profile",
            provider: "claude",
            profileId: "prof_claude_work",
            label: "회사",
            orgId: "personal",
            tokens: { input: 1_000_000, cacheRead: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
            requests: 2,
            sessions: 1,
            estimatedUsd: 3.0,
          },
          {
            key: "terminal",
            kind: "terminal",
            provider: null,
            profileId: null,
            label: "터미널 직접 사용",
            orgId: null,
            tokens: { input: 500_000, cacheRead: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
            requests: 1,
            sessions: 1,
            estimatedUsd: 1.5,
          },
        ],
      }),
    },
  });
  const page = await usagePage(app);
  const view = app.view;
  const list = await view.find(
    () => page.querySelector('[aria-label="프로필별 사용량"]'),
    "per-profile usage breakdown",
  );
  assert.match(list.textContent, /회사/);
  assert.match(list.textContent, /\$3\.00/);
  assert.match(list.textContent, /터미널 직접 사용/);
  assert.match(list.textContent, /\$1\.50/);
});
