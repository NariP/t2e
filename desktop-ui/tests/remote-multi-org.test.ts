import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import {createRoot} from "react-dom/client";
      import RemoteApp from "./components/remote-app";
      import {QRCodeSVG} from "qrcode.react";
      import {renderToStaticMarkup} from "react-dom/server";
      import {RemoteSettings} from "./components/remote-settings";
      import {hostCommand} from "./lib/host-commands";
      import {setOrganizations} from "./lib/orgs";
      setOrganizations([{id:"personal",name:"Personal"},{id:"work",name:"Work"}]);
      window.hostCommand = hostCommand;
      window.qr = value => renderToStaticMarkup(<QRCodeSVG value={value} marginSize={4} />);
      window.phone = () => createRoot(document.getElementById("root")).render(<RemoteApp />);
      window.mount = () => createRoot(document.getElementById("root")).render(<RemoteSettings />);
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: {
    ".css": "empty",
    ".md": "text",
    ".woff2": "empty",
    ".svg": "dataurl",
    ".png": "dataurl",
    ".webp": "dataurl",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.DEV": "false",
    "import.meta.env.MODE": '"test"',
  },
});

async function setup(t: TestContext) {
  const issued: unknown[] = [];
  const view = mountDesktop((await bundle).outputFiles[0].text, {
    async invoke(command: string, args: { action: { kind: string } }) {
      if (command === "workspace_query") return { projects: [], sessions: [], bots: [] };
      assert.equal(command, "remote_control");
      if (args.action.kind === "status")
        return {
          url: "https://phone.test",
          devices: [
            { id: "1", organizations: ["personal", "work"], organization: "personal" },
            { id: "2", organization: "work" },
          ],
        };
      issued.push(structuredClone(args));
      return { id: "code", code: "12345678", expires: Date.now() / 1000 + 300 };
    },
  });
  t.after(() => view.close());
  return { ...view, issued, host: view.doc.defaultView.hostCommand };
}

test("remote settings retain both checks, remove just one and issue the selected scope", async (t) => {
  const view = await setup(t);
  view.doc.defaultView.mount();
  await view.button("원격 연결 끄기");
  const create = view.doc.querySelector(".remote-pair-actions button");
  const checks = [...view.doc.querySelectorAll('.remote-organizations [role="checkbox"]')];
  const toggle = async (index: number) => {
    const check = checks[index];
    const before = check.getAttribute("aria-checked");
    check.click();
    await view.find(() => check.getAttribute("aria-checked") !== before, "checkbox toggle");
  };
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["true", "true"],
  );
  await toggle(0);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["false", "true"],
  );
  await toggle(1);
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  await view.click("연결 코드 만들기");
  assert.deepEqual(view.issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: false } },
  ]);
});

test("remote_code rejects empty selections and sends distinct IDs and explicit write permission", async (t) => {
  const { host, issued } = await setup(t);
  for (const organizations of [undefined, "work", [], [" ", null]]) {
    await assert.rejects(host("remote_code", { organizations }), /하나 이상/);
  }
  await host("remote_code", { organizations: [" personal ", "work", "work", ""], execute: true });
  assert.deepEqual(issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: true } },
  ]);
});

test("remote_status prefers an array and accepts legacy single organization devices", async (t) => {
  const { host } = await setup(t);
  const status = await host("remote_status");
  assert.deepEqual(
    structuredClone(status.devices.map((d: { organizations: string[] }) => d.organizations)),
    [["personal", "work"], ["work"]],
  );
});

test("remote settings render the pairing URL as a QR and copy the raw digits", async (t) => {
  const view = await setup(t);
  const w = view.doc.defaultView;
  let copied = "";
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: async (code: string) => {
        copied = code;
      },
    },
  });
  w.mount();
  await view.button("원격 연결 끄기");
  view.doc.querySelector('.remote-organizations [role="checkbox"]').click();
  await view.click("연결 코드 만들기");
  const code = await view.find(() => view.doc.querySelector(".pair-code strong"), "pairing code");
  assert.equal(code.textContent, "1234 5678");
  const expected = view.doc.createElement("div");
  expected.innerHTML = w.qr("https://phone.test/remote#code=12345678");
  const modules = (root: ParentNode) =>
    root.querySelector("svg path:last-child")?.getAttribute("d");
  assert.ok(modules(expected));
  await view.find(() => view.doc.querySelector(".pair-code > svg"), "pairing QR code");
  assert.equal(modules(view.doc.querySelector(".pair-code")), modules(expected));
  await view.click("코드 복사");
  assert.equal(copied, "12345678");
});

test("RemoteApp fills leading zeros and scrubs pairing credentials without losing deep links", async (t) => {
  for (const [suffix, expected] of [
    ["#code=01234567", "01234567"],
    ["&code=12345678", "12345678"],
    ["#code=123abc45", ""],
  ]) {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      {},
      { path: `/remote?project=test${suffix}` },
    );
    t.after(() => view.close());
    const w = view.doc.defaultView;
    w.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: "Pair" }) });
    w.phone();
    const input = await view.find(
      () => view.doc.querySelector('input[inputmode="numeric"]'),
      "phone login",
    );
    assert.equal(input.value, expected);
    assert.equal(w.location.search, "?project=test");
    assert.equal(w.location.hash, "");
    assert.ok(view.doc.querySelector('img[src="/brand/t2e-face-128.webp"][alt="티투이"]'));
  }
});

const first = "aaaaaaaa-1111-4222-8333-444444444444";
const second = "bbbbbbbb-1111-4222-8333-444444444444";
async function paired(t: TestContext, full: boolean, writable: boolean) {
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {},
    { path: "/remote", visible: true },
  );
  t.after(() => view.close());
  const w = view.doc.defaultView;
  w.HTMLCanvasElement.prototype.getContext = () => null;
  const calls = new Set<string>();
  const organizations = full ? [first, second, "personal"] : [first];
  const projects: { id: string; name: string; org: string; path: string; assistant?: boolean }[] = [
    { id: "project", name: "Notes", org: first, path: "" },
  ];
  projects.push({ id: `today:${first}`, name: "Legacy", org: first, path: "", assistant: true });
  if (full) projects.push({ id: "today", name: "오늘", org: "all", path: "", assistant: true });
  const session = {
    id: "desktop",
    projectId: "today",
    provider: "codex",
    title: "Daily",
    messages: [],
    status: writable ? "idle" : "running",
    runId: "turn",
    updatedAt: "2026-01-01",
    activities: [],
    approvals: [{ id: "approval", kind: "approval", title: "Approve?", details: "" }],
    settingsHistory: [],
    context: "",
  };
  const messages = [{ id: "1", role: "user", text: "From desktop", request: "previous" }];
  const sent: { prompt: string; projectId: string; sessionId: string }[] = [];
  let name = "First Team";
  const frames: string[] = [];
  new w.MutationObserver(() => frames.push(view.doc.body.textContent)).observe(view.doc.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  w.fetch = async (url: string, init: RequestInit) => {
    const { command, args } = JSON.parse(String(init.body));
    const ok = (value: unknown) => ({ ok: true, json: async () => value });
    if (url === "/api/command") return ok({ organizations, writable });
    calls.add(command);
    const result = (value: unknown) => ok({ result: value });
    if (command === "organizations") {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return result(
        [
          { id: first, name },
          { id: "personal", name: "Personal" },
          { id: second, name: second },
        ].filter((row) => organizations.includes(row.id)),
      );
    }
    if (command === "start_work") {
      sent.push(args);
      messages.push({
        id: String(messages.length + 1),
        role: "user",
        text: args.prompt,
        request: args.clientMessageId,
      });
      return result(session.id);
    }
    if (command === "workspace_sync")
      return result({
        epoch: "test",
        revision: 1,
        reset: true,
        projects,
        sessions: full ? [session] : [],
        bots: [
          {
            id: "writer",
            responsibility: "Draft",
            name: "Writer",
            org: first,
            scope: { kind: "orgs", orgs: [first] },
            status: "active",
            sessionIds: [],
            chatHistory: [],
            taskInfo: {},
            plans: [],
            order: 0,
          },
        ],
        order: { projects: projects.map((p) => p.id), sessions: full ? ["desktop"] : [] },
        details: Object.hasOwn(args.request.details, "desktop")
          ? [
              {
                id: "desktop",
                metadata: session,
                reset: true,
                messageCount: messages.length,
                messages: messages.map((message, index) => ({ index, message })),
              },
            ]
          : [],
      });
    if (command === "reply_snapshot")
      return result({
        sessionId: args.sessionId,
        runId: "turn",
        sequence: 1,
        updatedAt: "2026-01-01T00:00:01Z",
        messages: [{ id: "live:turn", role: "assistant", text: "Live answer" }],
      });
    if (command === "deployment_dashboard") return result({ org: args.org, accounts: [] });
    if (command === "answer_work") {
      const isApproved =
        args.sessionId === "desktop" && args.approvalId === "approval" && args.allow;
      if (isApproved) session.approvals = [];
      return result({});
    }
    if (command === "inbox_state") return result({ items: [], sources: [] });
    return result([]);
  };
  w.phone();
  return {
    ...view,
    calls,
    sent,
    frames,
    rename() {
      name = "Renamed Team";
      w.dispatchEvent(new w.Event("online"));
    },
  };
}

function checkPhoneCommands(calls: Set<string>) {
  const rpc = ["rpc.rs", "rpc/actions.rs"]
    .map((file) => readFileSync(resolve(src, "../../src-tauri/src/remote", file), "utf8"))
    .join("\n");
  for (const command of calls)
    assert.match(rpc, new RegExp(`"${command}"\\s*(?:\\||=>|if )`), command);
}

test("partial phone loads names before rendering and explains why Today is unavailable", async (t) => {
  const view = await paired(t, false, true);
  await view.click("메뉴 열기");
  await view.find(
    () => view.doc.querySelector(".remote-drawer nav > section > div > h3"),
    "project group",
  );
  assert.match(view.doc.body.textContent, /오늘을 쓰려면 모든 조직을 공유해 다시 연결해 주세요/);
  assert.doesNotMatch(view.doc.body.textContent, /오늘 대화|Legacy/);
  assert.equal(view.doc.querySelectorAll(".remote-folder").length, 1);
  assert.equal(view.doc.querySelector(".remote-heading small").textContent, "First Team / Notes");
  assert.equal(
    view.doc.querySelector(".remote-drawer nav > section > div > h3").textContent,
    "First Team",
  );
  assert.equal(view.doc.querySelector(".remote-bots h4").textContent, "First Team");
  view.rename();
  await view.find(
    () => view.doc.querySelector(".remote-bots h4")?.textContent === "Renamed Team",
    "bot group rename",
  );
  await view.find(() => view.doc.body.textContent.includes("Renamed Team"), "renamed organization");
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  assert.ok(view.calls.has("organizations"));
  checkPhoneCommands(view.calls);
});

test("read-only phone opens one global Today and streams the desktop reply", async (t) => {
  const view = await paired(t, true, false);
  await view.click("메뉴 열기");
  await view.button("오늘 대화");
  assert.equal(view.doc.body.textContent.match(/오늘 대화/g)?.length, 1);
  assert.match(view.doc.body.textContent, /알 수 없는 조직/);
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  await view.click("오늘 대화");
  await view.find(() => view.doc.body.textContent.includes("Live answer"), "live reply");
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "desktop history");
  assert.ok(view.doc.querySelector("textarea").disabled);
  assert.ok(view.calls.has("reply_snapshot"));
  assert.ok(view.doc.querySelector(".tool-card button").disabled);
  checkPhoneCommands(view.calls);
});

test("phone sends consecutive messages to the same desktop Today using numeric message receipts", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "desktop conversation");
  await view.click("승인·답변");
  await view.find(() => !view.doc.body.textContent.includes("Approve?"), "desktop approval");
  assert.ok(view.calls.has("answer_work"));
  const w = view.doc.defaultView;
  const set = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set;
  for (const prompt of ["First message", "Another message"]) {
    const input = view.doc.querySelector(".remote-compose-dock textarea");
    set?.call(input, prompt);
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    await view.click("전송");
    await view.find(() => view.sent.some((s) => s.prompt === prompt), "phone submission");
    await view.find(() => view.doc.body.textContent.includes(prompt), "sent message");
  }
  assert.deepEqual(
    view.sent.map((s) => [s.projectId, s.sessionId]),
    [
      ["today", "desktop"],
      ["today", "desktop"],
    ],
  );
  checkPhoneCommands(view.calls);
});

test("deployment picker renders the shared name and refreshes without displaying its ID", async (t) => {
  const view = await paired(t, true, false);
  await view.click("메뉴 열기");
  await view.click("배포");
  const picker = await view.find(
    () => view.doc.querySelector(".remote-deployments [role=combobox]"),
    "deployment organization",
  );
  assert.match(picker.textContent, /First Team/);
  view.rename();
  await view.find(
    () => picker.textContent.includes("Renamed Team"),
    "deployment organization rename",
  );
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  checkPhoneCommands(view.calls);
});
