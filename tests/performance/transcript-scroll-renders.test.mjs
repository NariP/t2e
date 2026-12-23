import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../support/ui.mjs";
import { bundleScreen, countRenders, mountScreen } from "./render-harness.mjs";

const counted = {
  "components/inquiry-progress.tsx": "InquiryProgress",
  "components/followup-controls.tsx": "FollowupList",
  "components/capture-receipts.tsx": "CaptureReceipts",
  "components/chat-blocks/markdown.tsx": "ChatMarkdown",
};
const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
const session = {
  id: "s1",
  projectId: "p1",
  provider: "codex",
  title: "Thread",
  kind: "",
  status: "idle",
  archived: false,
  reviewOnly: false,
  model: null,
  effort: null,
  remoteId: null,
  settingsHistory: [],
  activities: [],
  updatedAt: at,
  messages: messages(30),
};

function messages(length) {
  return Array.from({ length }, (_, i) => ({
    id: i + 1,
    role: i % 2 ? "assistant" : "user",
    text: `message ${i}`,
    at,
  }));
}

function renderCounters(extra = {}) {
  return Object.fromEntries(
    Object.entries({ ...counted, ...extra }).map(([file, name]) => [
      file,
      (real) => `export * from ${JSON.stringify(real)};\n${countRenders(name)(real)}`,
    ]),
  );
}

test("scrolling an open conversation redraws none of the rows or the controls under it", async (t) => {
  const stubs = renderCounters();
  stubs["lib/use-streaming-messages.ts"] = (real) =>
    `import { useStreamingMessages as real } from ${JSON.stringify(real)};
export function useStreamingMessages(...args) {
  globalThis.renders.transcript = (globalThis.renders.transcript ?? 0) + 1;
  return real(...args);
}`;
  const view = mountScreen(
    await bundleScreen({ VirtualMessages: "@/components/virtual-messages" }, stubs),
    { height: 400 },
  );
  t.after(() => view.close());
  const s = view.screen;
  s.Host = function Host() {
    const ref = s.useRef(null);
    return s.createElement(
      "div",
      { ref, className: "scroll" },
      s.createElement(s.VirtualMessages, {
        session,
        projectId: "p1",
        name: "Codex",
        scrollRef: ref,
      }),
    );
  };
  await view.render("Host", {});
  await waitFor(() => view.renders.CaptureReceipts > 0, "initial transcript rows");
  const shown = view.doc.querySelectorAll(".virtual-message").length;
  assert.ok(shown > 0 && shown < session.messages.length, `${shown} rows drawn`);
  assert.ok(view.renders.CaptureReceipts > 0, "receipts under user messages are drawn");
  view.reset();
  const scroller = view.doc.querySelector(".scroll");
  for (let i = 0; i < 3; i++) {
    scroller.dispatchEvent(new view.window.Event("scroll"));
    await view.settle();
  }
  await waitFor(() => view.renders.transcript >= 2, "scroll rendering");
  await view.settle();
  assert.equal(view.doc.querySelectorAll(".virtual-message").length, shown);
  const { transcript, ...children } = view.renders;
  assert.ok(transcript >= 2, `the transcript redrew ${transcript} times while scrolling`);
  assert.deepEqual(children, {
    InquiryProgress: 0,
    FollowupList: 0,
    CaptureReceipts: 0,
    ChatMarkdown: 0,
  });
});

test("typing beside 500 messages redraws the composer but not the transcript or adjacent controls", async (t) => {
  const stubs = renderCounters({
    "components/ui/input.tsx": "Textarea",
    "components/context-indicator.tsx": "CompactionNotice",
    "components/virtual-messages.tsx": "VirtualMessages",
  });
  const code = await bundleScreen(
    {
      ProjectWorkspace: "@/components/project-workspace",
      workspaceStore: "@/lib/workspace-store",
    },
    stubs,
  );
  const view = mountScreen(code, { height: 400 });
  t.after(() => view.close());
  const project = { id: "p1", org: "personal", path: "/fixture/p1", name: "Project" };
  const current = { ...session, messages: messages(500), approvals: [], followUps: [] };
  const other = { ...session, id: "s2", title: "Other thread" };
  const publish = (sibling, selected = current) =>
    view.screen.workspaceStore.setState(
      {
        data: { projects: [project], sessions: [selected, sibling] },
        error: "",
      },
      true,
    );
  publish(other);
  await view.render("ProjectWorkspace", {
    org: project.org,
    seed: { projectId: project.id, sessionId: current.id, provider: current.provider },
  });
  const field = view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]');
  assert.ok(field);
  const rows = () => [...view.doc.querySelectorAll(".virtual-message")];
  const initial = rows();
  assert.ok(initial.length > 0 && initial.length < current.messages.length);
  const isolated = ["VirtualMessages", "CompactionNotice", ...Object.values(counted)];
  for (const name of isolated) assert.ok(view.renders[name] > 0, `${name} was mounted`);
  view.reset();
  for (const value of ["저", "저장", "저장 전", "저장 전 ".repeat(30)]) {
    const before = view.renders.Textarea;
    await view.type(field, value);
    assert.equal(field.value, value);
    assert.ok(view.renders.Textarea > before, "React processed the draft change");
  }
  const edits = view.renders.Textarea;
  publish({ ...other, messages: [...other.messages, { id: 31, role: "user", text: "other", at }] });
  await view.settle();
  assert.equal(view.renders.Textarea, edits, "another conversation did not redraw the composer");
  for (const name of isolated) assert.equal(view.renders[name], 0, name);
  const after = rows();
  assert.equal(after.length, initial.length);
  for (const [index, row] of initial.entries()) assert.ok(after[index] === row);
  assert.ok(!view.doc.querySelector(".compaction-notice"));
  publish(other, {
    ...current,
    status: "waiting",
    activities: [{ detail: "t2e:compaction:start" }],
  });
  await view.settle();
  const notices = [...view.doc.querySelectorAll(".compaction-notice")];
  assert.equal(notices.length, 1, "the current session still updates");
  assert.ok(notices[0].closest(".work-transcript"), "the notice stays out of the composer");
  t.diagnostic(
    `${initial.length} mounted rows retained, ${edits} composer renders, zero unrelated renders`,
  );
});
