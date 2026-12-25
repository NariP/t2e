import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { stateOf } from "../src/lib/task-list.ts";
import { textFor } from "../src/lib/translation.ts";
import type { Workspace } from "../src/lib/workspace.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import {DecisionRenderer, DecisionSlot, useDecisionEntries} from "./components/inline-decisions";
      import {ApprovalCard} from "./components/approval-card";
      import {botTaskSummary, useBotTaskRows} from "./components/bot-flows-live";
      import {botState, useBotViewOfChat} from "./lib/bots";
      import {textFor} from "./lib/translation";
      import {workspaceStore} from "./lib/workspace-store";
      import {readWorkspace, workspaceSnapshot} from "./lib/host-workspace";
      import {createWorkspaceSync} from "./lib/workspace-sync";
      const client = createWorkspaceSync(readWorkspace);
      window.sync = () => client.read([]);
      window.selected = () => client.read(["t"]);
      window.snapshot = workspaceSnapshot;
      const root = createRoot(document.getElementById("root"));
      function Summary() {
        const view = useBotViewOfChat("chat");
        const {counts} = useBotTaskRows(view);
        const chat = view.sessions.find(s => s.id === "chat");
        return <>
          <span id="summary">{botTaskSummary(counts)}</span>
          <span id="status">{botState(view.bot, view.sessions, textFor("ko")).line}</span>
          {chat && <Decisions chat={chat} />}
        </>;
      }
      function Decisions({chat}) {
        const {entries, origin} = useDecisionEntries(chat);
        return <DecisionRenderer value={a => <ApprovalCard approval={a} onAnswer={async () => {}} />}>
          {entries.map(entry => (
            <DecisionSlot key={entry.key} entry={entry} from={origin(entry.sessionId)} />
          ))}
        </DecisionRenderer>;
      }
      window.render = data => flushSync(() => {
        workspaceStore.setState({data});
        root.render(<Summary />);
      });
      window.unmount = () => root.unmount();
    `,
  },
  plugins: [
    {
      name: "isolated-workspace",
      setup(builder) {
        builder.onLoad({ filter: /\/workspace-store\.ts$/ }, () => ({
          resolveDir: src,
          contents:
            'import {createStore} from "zustand/vanilla"; export const workspaceStore = createStore(() => ({}));',
        }));
        builder.onLoad({ filter: /\/workspace\.ts$/ }, () => ({
          contents:
            "export const remoteWorkspace = false, nativeWorkspace = true, call = async () => {};",
        }));
        builder.onLoad({ filter: /\/workbench\.tsx$/ }, () => ({
          contents: "export const useWorkbench = () => ({});",
        }));
        builder.onLoad({ filter: /\/bot-task-board\.tsx$/ }, () => ({
          contents: "export const TaskModelChip = () => null;",
        }));
        builder.onLoad({ filter: /\/capture-records\.ts$/ }, () => ({
          contents: "export const openCaptureSource = () => {};",
        }));
      },
    },
  ],
  alias: { "@": src },
  write: false,
  bundle: true,
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

for (const method of ["sync", "snapshot"] as const) {
  test(`${method} shows and clears approval cards for an unopened bot task`, async (t) => {
    const decisions = [
      {
        id: "ask",
        thread: "child",
        kind: "approval",
        prompt: "검토 요청\n작업 상세",
        choices: [],
        options: {
          operation: "update",
          presentation: {
            title: "검토 요청",
            reason: "작업을 확인해 주세요",
            targets: [{ label: "파일", value: "sample.txt" }],
            blocks: [],
            expanded: false,
          },
        },
      },
      {
        id: "pick",
        thread: "child",
        kind: "question",
        prompt: "골라 주세요",
        choices: ["가", "나"],
      },
    ];
    const view = mountDesktop((await bundle).outputFiles[0].text, {
      async invoke(command: string, args: { request: { kind: string }; summary?: boolean }) {
        assert.equal(command, "workspace_query");
        if (args.request.kind === "relations") return [];
        assert.equal(args.request.kind, "rendererIndex");
        const rows = {
          projects: [{ id: "project", name: "Project", org: "personal" }],
          bots: [{ id: "bot", name: "Planner", org: "personal", memory: "" }],
          sessions: [
            {
              id: "chat",
              org: "personal",
              spaceKind: "bot",
              projectId: "bot",
              title: "Chat",
              status: "idle",
            },
            {
              id: "child",
              org: "personal",
              spaceKind: "project",
              projectId: "project",
              botId: "bot",
              title: "Task",
              status: decisions.length ? "waiting" : "running",
            },
          ],
          approvals: [...decisions],
        };
        return args.summary ? { revision: String(decisions.length), rows } : rows;
      },
    });
    const w = view.doc.defaultView;
    t.after(() => {
      w.unmount();
      view.close();
    });
    const read = async () => {
      const data: Workspace = await w[method]();
      const task = data.sessions.find((s) => s.id === "child");
      assert.ok(task);
      assert.equal(task.kind, "bot-task");
      assert.equal(task.summaryOnly, true);
      assert.equal(data.sessions.find((s) => s.id === "chat")?.approvals.length, 0);
      w.render(data);
      return task;
    };
    const task = await read();
    assert.equal(task.status, "waiting");
    assert.equal(task.approvals.length, 2);
    assert.equal(task.approvals[0]?.title, "검토 요청");
    assert.equal(task.approvals[0]?.details, "작업 상세");
    assert.equal(task.approvals[0]?.operation, "update");
    assert.equal(task.approvals[1]?.questions?.[0]?.options?.[1]?.label, "나");
    assert.equal(stateOf(task), "warn");
    assert.equal(view.doc.querySelector("#summary")?.textContent, "확인 필요 1");
    assert.match(view.doc.querySelector("#status")?.textContent, /검토 요청 — 확인해 주세요/u);
    const region = ".decision-slot";
    assert.equal(view.doc.querySelectorAll(`${region} .approval-card`).length, 2);
    assert.equal(view.doc.querySelector(`${region} p`)?.textContent, "Project · Task");
    assert.equal(view.doc.querySelectorAll(`${region} .approval-preview`).length, 1);
    assert.match(view.doc.querySelector(`${region} .approval-preview`)?.textContent, /sample\.txt/);
    decisions.shift();
    assert.equal((await read()).approvals[0]?.id, "pick");
    assert.equal(view.doc.querySelectorAll(`${region} .approval-card`).length, 1);
    decisions.pop();
    const resolved = await read();
    assert.equal(resolved.approvals.length, 0);
    assert.equal(resolved.status, "running");
    assert.ok(!view.doc.querySelector(region));
    assert.equal(view.doc.querySelector("#summary")?.textContent, "진행 중 1");
  });
}

test("desktop applies partial lists without polling idle details or task relations", async (t) => {
  const calls: string[] = [];
  const thread = {
    id: "t",
    org: "personal",
    spaceKind: "project",
    projectId: "p",
    botId: "b",
    title: "Task",
    detailKey: "1",
    historyKey: 0,
  };
  const sibling = { ...thread, id: "u", botId: null, taskParent: "t", title: "Child" };
  const responses = [
    {
      revision: "1",
      rows: {
        projects: [{ id: "p", org: "personal", name: "p" }],
        sessions: [thread, sibling],
        bots: [],
      },
    },
    { revision: "1" },
    {
      revision: "2",
      patch: true,
      rows: { projects: [], sessions: [{ ...sibling, title: "Edited" }] },
    },
    {
      revision: "3",
      patch: true,
      rows: { projects: [], sessions: [{ ...thread, detailKey: "2" }] },
      order: { projects: ["p"], sessions: ["t"] },
    },
  ];
  const view = mountDesktop((await bundle).outputFiles[0].text, {
    async invoke(_command: string, args: { request: { kind: string }; known?: string }) {
      calls.push(args.request.kind);
      if (args.request.kind === "rendererIndex") {
        assert.deepEqual(JSON.parse(args.known ?? "{}").details, ["t"]);
        return responses.shift();
      }
      if (args.request.kind === "messageFeed")
        return {
          messages: [{ id: 1, role: "user", text: "original" }],
          more: false,
          cursor: { message: 1, edit: 0 },
        };
      return [];
    },
  });
  const w = view.doc.defaultView;
  t.after(() => {
    w.unmount();
    view.close();
  });
  await w.selected();
  await w.selected();
  const data: Workspace = await w.selected();
  assert.equal(data.sessions[0]?.messages[0]?.text, "original");
  assert.equal(data.sessions[1]?.title, "Edited");
  assert.equal(data.sessions[1]?.botId, "b");
  assert.equal(calls.filter((kind) => kind === "messageFeed").length, 1);
  assert.equal(calls.includes("relations"), false);
  assert.equal((await w.selected()).sessions.length, 1);
  assert.equal(calls.filter((kind) => kind === "messageFeed").length, 2);
});

test("the workspace forwards the current run report to the conversation label", async (t) => {
  const { sessionStatusLabel } = await import("../src/lib/session-status.ts");
  let status = "completed";
  const view = mountDesktop((await bundle).outputFiles[0].text, {
    async invoke(_command: string, args: { request: { kind: string } }) {
      if (args.request.kind === "relations") return [];
      const outcome = {
        source: "agent_report",
        status,
        evidence: ["verified"],
        remaining: status === "completed" ? [] : ["open"],
      };
      return {
        projects: [{ id: "project", name: "Project", org: "personal" }],
        bots: [],
        sessions: [
          {
            id: "chat",
            org: "personal",
            spaceKind: "project",
            projectId: "project",
            title: "Chat",
            status: "completed",
            runId: "current",
            settingsHistory: [{ event: "task_outcome", runId: "current", outcome }],
          },
        ],
      };
    },
  });
  t.after(() => {
    view.doc.defaultView.unmount();
    view.close();
  });
  for (const [value, label] of Object.entries({
    completed: "완료 보고",
    incomplete: "미완료",
    needs_input: "확인 필요",
  })) {
    status = value;
    const data: Workspace = await view.doc.defaultView.snapshot();
    const session = data.sessions[0];
    assert.ok(session);
    assert.equal(sessionStatusLabel(session, textFor("ko")), label);
    assert.equal(
      sessionStatusLabel({ ...session, runId: "later" }, textFor("ko")),
      "응답 종료 · 완료 미확인",
    );
  }
});
