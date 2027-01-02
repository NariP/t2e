import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../support/ui.mjs";
import {
  bundleScreen,
  renderCounters as counters,
  mountScreen,
  sessionFixture,
} from "./render-harness.mjs";

const counted = {
  "components/inquiry-progress.tsx": "InquiryProgress",
  "components/followup-controls.tsx": "FollowupList",
  "components/capture-receipts.tsx": "CaptureReceipts",
  "components/chat-blocks/markdown.tsx": "ChatMarkdown",
};
const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
const session = sessionFixture({ updatedAt: at, messages: messages(30) });

function messages(length) {
  return Array.from({ length }, (_, i) => ({
    id: i + 1,
    role: i % 2 ? "assistant" : "user",
    text: `message ${i}`,
    at,
  }));
}

const renderCounters = (extra = {}) => counters({ ...counted, ...extra });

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
  const controls = {
    "components/session-git-line.tsx": "SessionGitLine",
    "components/git-actions.tsx": "GitActions",
    "components/approval-card.tsx": "ApprovalCard",
    "components/provider-profile-select.tsx": "ProviderProfileSelect",
    "components/model-settings.tsx": "ModelSettings",
    "components/permission-control.tsx": "PermissionControl",
    "components/voice-input.tsx": "VoiceInput",
  };
  const stubs = renderCounters({
    ...controls,
    "components/chat-composer.tsx": "ChatComposer",
    "features/creative/Progress.tsx": "ConversationStrip",
    "components/ui/input.tsx": "Textarea",
    "components/virtual-messages.tsx": "VirtualMessages",
  });
  for (const [file, action] of [
    ["components/voice-input.tsx", "onActiveChange"],
    ["components/permission-control.tsx", "onChange"],
  ]) {
    const name = controls[file];
    stubs[file] = (real) => `
      import {createElement} from "react";
      import {${name} as Control} from ${JSON.stringify(real)};
      export function ${name}(props) {
        globalThis.renders.${name}=(globalThis.renders.${name}??0)+1;
        globalThis.change${name}=props.${action};
        return createElement(Control,props);
      }`;
  }
  stubs["components/context-indicator.tsx"] = (real) => `
    import * as actual from ${JSON.stringify(real)};
    export * from ${JSON.stringify(real)};
    ${["CompactionNotice", "ContextIndicator"]
      .map(
        (name) => `export function ${name}(props){
      globalThis.renders.${name}=(globalThis.renders.${name}??0)+1;
      return actual.${name}(props);
    }`,
      )
      .join("\n")}`;
  stubs["components/use-today-overview.ts"] = (real) => `export * from ${JSON.stringify(real)};
    import {useEffect} from "react";
    export function useTodayOverview(key){
      useEffect(()=>{globalThis.renders.overview=(globalThis.renders.overview??0)+1;},[key]);
      return {refresh:()=>{},overviewError:""};
    }`;

  const countInput = stubs["components/ui/input.tsx"];
  stubs["components/ui/input.tsx"] = (real) =>
    countInput(real).replace(
      "return render(props);",
      "globalThis.selectSubscribed=!!props.onSelect; return render(props);",
    );
  stubs["lib/session-git.ts"] = (real) =>
    `export * from ${JSON.stringify(real)}; export const useSessionGit = () => ({s1:{branch:"main", ahead:0, behind:0, dirty:false}});`;
  stubs["lib/use-engine-commands.ts"] = () => `
    import {engineCommandCache} from "@/lib/engine-command-cache";
    const commands=["/simplify","$triage","/code-review"].map(insert=>({insert,name:insert.slice(1),description:"",kind:"skill",enabled:true}));
    export function useEngineCommands(provider) {
      engineCommandCache.set(provider+":fixture",{at:0,commands});
      return {commands,loading:false,error:""};
    }`;
  const code = await bundleScreen(
    {
      useBotView: "@/lib/bots",
      TodayWorkspace: "@/components/today-workspace",
      ProjectWorkspace: "@/components/project-workspace",
      workspaceStore: "@/lib/workspace-store",
    },
    stubs,
  );
  const view = mountScreen(code, { height: 400 });
  t.after(() => view.close());
  const project = { id: "p1", org: "personal", path: "/fixture/p1", name: "Project" };
  const current = {
    ...session,
    messages: messages(500),
    decisions: [{ id: "a", thread: "s1", kind: "approval", state: "pending", after: 1 }],
    approvals: [{ id: "a", kind: "approval", title: "Run build", details: "" }],
    followUps: [],
  };
  const other = { ...session, id: "s2", title: "Other thread" };
  const bots = [
    {
      id: "reviewer",
      name: "Reviewer",
      org: "personal",
      scope: { kind: "all" },
      status: "active",
      sessionIds: [],
      responsibility: "Review",
    },
  ];
  const publish = (sibling, selected = current) =>
    view.screen.workspaceStore.setState(
      {
        data: { bots, projects: [project], sessions: [selected, sibling] },
        error: "",
      },
      true,
    );
  await t.test("bot subscribers share one task scan per snapshot", async () => {
    let scans = 0;
    const sessions = new Proxy([current, other], {
      get(target, key) {
        if (key === "filter") scans++;
        return Reflect.get(target, key);
      },
    });
    view.screen.workspaceStore.setState(
      { data: { projects: [project], sessions, bots }, error: "" },
      true,
    );
    view.screen.BotReaders = function BotReaders() {
      const first = view.screen.useBotView("reviewer");
      const second = view.screen.useBotView("reviewer");
      view.window.shared = first === second;
      return null;
    };
    await view.render("BotReaders", {});
    assert.deepEqual([view.window.shared, scans], [true, 1]);
  });
  publish(other);
  await view.render("ProjectWorkspace", {
    org: project.org,
    seed: { projectId: project.id, sessionId: current.id, provider: current.provider },
  });
  const field = view.doc.querySelector('textarea[aria-label="Project task request"]');
  assert.ok(field);
  const rows = () => [...view.doc.querySelectorAll(".virtual-message")];
  const initial = rows();
  assert.ok(initial.length > 0 && initial.length < current.messages.length);
  const isolated = ["VirtualMessages", "CompactionNotice", ...Object.values(counted)];
  isolated.push(...Object.values(controls), "ContextIndicator", "ConversationStrip");

  async function measure(input) {
    input.focus();
    await view.settle();
    view.reset();
    for (const value of [
      "s",
      "sa",
      "save first",
      "save first ".repeat(30),
      "@Reviewer /simplify now",
      "$triage work",
      "/code-review work",
    ]) {
      const before = view.renders.Textarea;
      await view.type(input, value);
      input.setSelectionRange(value.length - 1, value.length - 1);
      view.doc.dispatchEvent(new view.window.Event("selectionchange"));
      await view.settle();

      assert.equal(input.value, value);
      assert.ok(view.renders.Textarea > before, "React processed the draft change");
      assert.equal(view.renders.Textarea - before, 1, value);
      if (value.includes("@")) assert.ok(view.doc.querySelector(".tag-mark[data-kind=bot]"));
      if (/[/$]/u.test(value)) assert.ok(view.doc.querySelector(".tag-mark[data-kind=skill]"));
    }
    t.diagnostic(`${input.getAttribute("aria-label")} ${JSON.stringify(view.renders)}`);
    assert.equal(view.renders.Textarea, 7);
    for (const name of isolated) assert.equal(view.renders[name] ?? 0, 0, name);
  }

  for (const name of isolated) assert.ok(view.renders[name] > 0, `${name} was mounted`);
  await measure(field);
  const edits = view.renders.Textarea;
  await t.test("bot activity with unchanged names does not wake a closed launcher", async () => {
    view.reset();
    view.screen.workspaceStore.setState(
      {
        data: {
          projects: [project],
          sessions: [current, other],
          bots: bots.map((b) => ({ ...b, responsibility: "New status" })),
        },
        error: "",
      },
      true,
    );
    await view.settle();
    assert.equal(view.renders.Textarea, 0);
  });
  await t.test(
    "caret arrows and clicks open and close menus without global select tracking",
    async () => {
      for (const token of ["@Re", "/sim"]) {
        const prefix = `check ${token}`;
        await view.type(field, `${prefix} please`);
        field.setSelectionRange(prefix.length, prefix.length);
        field.dispatchEvent(
          new view.window.KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }),
        );
        await view.settle();
        const opened = field.getAttribute("aria-expanded");
        field.setSelectionRange(2, 2);
        field.click();
        await view.settle();
        assert.deepEqual(
          [opened, field.getAttribute("aria-expanded"), view.window.selectSubscribed],
          ["true", "false", false],
        );
      }
    },
  );
  await view.type(field, "plain");
  await t.test("inline menus track composing input before selectionchange", async () => {
    for (const word of ["@Re", "@Rev", "/sim", "/simp"]) {
      const prefix = `check ${word}`;
      const value = `${prefix} please`;
      view.reset();
      const setter = Object.getOwnPropertyDescriptor(
        view.window.HTMLTextAreaElement.prototype,
        "value",
      ).set;
      setter.call(field, value);
      field.setSelectionRange(prefix.length, prefix.length);
      field.dispatchEvent(
        new view.window.InputEvent("input", { bubbles: true, isComposing: true }),
      );
      assert.equal(field.getAttribute("aria-expanded"), "true", word);
      assert.equal(view.renders.Textarea, 1);
      await view.settle();
      assert.equal(view.renders.Textarea, 1);
    }
  });
  await t.test(
    "voice and permission changes do not redraw the transcript or approval",
    async () => {
      view.reset();
      view.window.changeVoiceInput(true);
      await view.settle();
      assert.ok(field.disabled);
      view.window.changeVoiceInput(false);
      await view.settle();
      assert.equal(field.disabled, false);
      const before = view.renders.PermissionControl;
      view.window.changePermissionControl("ask");
      await view.settle();
      assert.ok(view.renders.PermissionControl > before);
      for (const name of [
        "VirtualMessages",
        "ApprovalCard",
        "CompactionNotice",
        "ConversationStrip",
      ])
        assert.equal(view.renders[name], 0, name);
    },
  );
  publish(other);
  await view.type(field, "/code-review work");
  view.reset();
  const beforeSibling = view.renders.Textarea;
  publish({ ...other, messages: [...other.messages, { id: 31, role: "user", text: "other", at }] });
  await view.settle();
  assert.equal(
    view.renders.Textarea,
    beforeSibling,
    "another conversation did not redraw the composer",
  );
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

  const running = { ...current, status: "running", activities: [], usage: { total: 100 } };
  const personal = { ...project, assistant: true };
  async function stream(send) {
    send(running);
    await view.settle();
    view.reset();
    const writes = [];
    const storage = view.window.Storage.prototype;
    const original = storage.setItem;
    storage.setItem = function (key, value) {
      if (key.startsWith("t2e.notice-arrivals:v2:")) writes.push(key);
      original.call(this, key, value);
    };
    try {
      for (let i = 1; i <= 3; i++) {
        send({
          ...running,
          updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          activities: [{ detail: "tool", text: String(i), at }],
          messages: [
            ...current.messages,
            { id: 501, role: "assistant", text: "word ".repeat(i), at },
          ],
        });
        await view.settle();
      }
    } finally {
      storage.setItem = original;
    }
    assert.ok(view.renders.VirtualMessages >= 3);
    const names = [
      "ChatComposer",
      "Textarea",
      "ProviderProfileSelect",
      "ModelSettings",
      "ContextIndicator",
      "PermissionControl",
      "VoiceInput",
      "ConversationStrip",
    ];
    const counts = Object.fromEntries(names.map((n) => [n, view.renders[n] ?? 0]));
    t.diagnostic(
      JSON.stringify({ counts, writes: writes.length, overview: view.renders.overview }),
    );
    assert.deepEqual(
      [Object.values(counts), writes.length, view.renders.overview ?? 0],
      [names.map(() => 0), 0, 0],
    );
  }
  async function changes(send) {
    view.reset();
    send({ ...running, usage: { context: { usedTokens: 150, windowTokens: 300 } } });
    await view.settle();
    assert.ok(view.renders.ContextIndicator > 0, "usage changes remain visible");
    view.reset();
    send({ ...running, activities: [{ detail: "t2e:compaction:start" }] });
    await view.settle();
    assert.ok(view.renders.ContextIndicator > 0, "compaction changes remain visible");
  }
  await t.test("active project stream isolates the composer and avoids anchor writes", () =>
    stream((next) => publish(other, next)),
  );

  await changes((next) => publish(other, next));
  publish(other);
  await view.settle();
  view.reset();
  view.screen.workspaceStore.setState(
    { data: { bots, projects: [personal], sessions: [current] }, error: "" },
    true,
  );
  await view.render("TodayWorkspace", {
    org: "personal",
    historyId: current.id,
    setHistoryId: () => {},
    onProject: () => {},
  });

  for (const name of [
    "VirtualMessages",
    "VoiceInput",
    "ModelSettings",
    "PermissionControl",
    "ProviderProfileSelect",
  ])
    assert.ok(view.renders[name] > 0, name);
  await measure(view.doc.querySelector(".today-composer textarea"));

  await t.test("active Today stream isolates the composer and avoids arrival writes", () =>
    stream((next) =>
      view.screen.workspaceStore.setState(
        { data: { bots, projects: [personal], sessions: [next] }, error: "" },
        true,
      ),
    ),
  );
  await t.test("Today briefing ignores timestamps but notices title changes", async () => {
    const show = (updatedAt, title) =>
      view.screen.workspaceStore.setState(
        { data: { projects: [project], sessions: [{ ...other, updatedAt, title }] }, error: "" },
        true,
      );
    show(at, "same");
    await view.render("TodayWorkspace", {
      org: "personal",
      historyId: "",
      setHistoryId: () => {},
      onProject: () => {},
    });
    await view.settle();
    view.reset();
    show("2026-01-02T00:00:00Z", "same");
    await view.settle();
    const updates = view.renders.overview;
    show("2026-01-02T00:00:00Z", "renamed");
    await view.settle();
    assert.deepEqual([updates, view.renders.overview], [0, 1]);
  });
  await t.test("Today opens the bot draft with the caret after the appended prefix", async () => {
    const snapshot = [];
    const proto = view.window.HTMLTextAreaElement.prototype;
    const original = proto.setSelectionRange;
    proto.setSelectionRange = function (start, end, ...args) {
      if (this.closest(".today-composer")) snapshot.push([this.value, start, end]);
      return original.call(this, start, end, ...args);
    };
    try {
      view.screen.workspaceStore.setState(
        { data: { bots, projects: [personal], sessions: [current] }, error: "" },
        true,
      );
      await view.render("TodayWorkspace", {
        org: "personal",
        historyId: current.id,
        setHistoryId: () => {},
        onProject: () => {},
        composeBot: true,
        onDraftOpened: () => snapshot.push(view.doc.activeElement.value),
      });
      const field = view.doc.querySelector(".today-composer textarea");
      assert.ok(field.value.startsWith("/code-review work\n\n"));
      assert.deepEqual(snapshot, [
        [field.value, field.value.length, field.value.length],
        field.value,
      ]);
    } finally {
      proto.setSelectionRange = original;
    }
  });
  t.diagnostic(
    `${initial.length} mounted rows retained, ${edits} composer renders, zero unrelated renders`,
  );
});

test("empty creative status stays asleep on workspace signals and reloads on jobs", async (t) => {
  const code = await bundleScreen(
    { useProgress: "@/features/creative/Progress", signals: "@/lib/signals" },
    {
      "lib/workspace.ts": (real) => `export * from ${JSON.stringify(real)};
      export const nativeWorkspace=true;
      export const call=async command=>{if(command==="creative_action") globalThis.renders.calls++;return [];};`,
    },
  );
  const view = mountScreen(code);
  t.after(() => view.close());
  const timers = new Map();
  let id = 0;
  view.window.setTimeout = (fn, ms) => {
    timers.set(++id, { fn, ms });
    return id;
  };
  view.window.clearTimeout = (key) => timers.delete(key);
  view.screen.Probe = function Probe() {
    const result = view.screen.useProgress(["personal"]);
    view.renders.strip = (view.renders.strip ?? 0) + 1;
    view.window.revision = result.revision;
    return null;
  };
  async function fire() {
    for (const [key, timer] of [...timers]) {
      timers.delete(key);
      timer.fn();
    }
    await view.settle();
  }
  view.renders.calls = 0;
  await view.render("Probe", {});
  await fire();
  assert.equal(view.renders.calls, 1);
  const revision = view.window.revision;
  view.reset();
  view.screen.signals.workspaceChange.send();
  view.screen.signals.workspaceChange.send();
  await view.settle();
  const delays = [...timers.values()].map((timer) => timer.ms);
  await fire();
  const renders = view.renders.strip;
  const emptyCalls = view.renders.calls;
  view.screen.signals.generationChange.send();
  await view.settle();
  await fire();
  assert.deepEqual(
    [delays, renders, emptyCalls, view.renders.calls - emptyCalls, view.window.revision - revision],
    [[250], 0, 1, 1, 1],
  );
});
