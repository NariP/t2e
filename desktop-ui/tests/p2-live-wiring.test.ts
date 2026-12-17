import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildUi as build } from "../../tests/support/ui.mjs";

const provider = {
  id: "local",
  label: "Local",
  kind: "local_lm_studio",
  defaultModel: "demo",
  baseUrl: "http://localhost:1234/v1",
  createdAt: 1,
  updatedAt: 1,
  capabilities: {
    supportsTools: false,
    supportsVision: false,
    supportsCodeMode: false,
    isLocal: true,
  },
};
const profiles = ["first", "next"].map((id, i) => ({
  id,
  providerId: "local",
  label: id,
  orgId: null,
  vaultKeyAlias: "",
  isActive: i === 0,
  createdAt: 1,
  updatedAt: 1,
}));

async function setup(t: import("node:test").TestContext, native = true) {
  const dom = new JSDOM("<main></main>", {
    url: "https://fixture.invalid",
    pretendToBeVisual: true,
  });
  const directory = mkdtempSync(join(tmpdir(), "t2e-ipc-"));
  const win = dom.window;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const replies = new Map<string, unknown>([
    ["custom_providers_list", [provider]],
    ["custom_provider_profiles_list", profiles],
    [
      "custom_provider_profile_switch",
      { providerId: "local", activeProfileId: "next", runningSessionsUnaffected: 4 },
    ],
    ["custom_provider_check_capabilities", ["Vision unavailable"]],
    ["custom_provider_delete", null],
    [
      "workspace_build_lock_status",
      { owner_thread: "t", command: "cargo test", acquired_at: 100, queued_waiters: 2 },
    ],
    [
      "jobs_interrupted_work_list",
      [{ jobId: "job", kind: "chat", prompt: "Check build", reason: "app_restarted" }],
    ],
    ["jobs_interrupted_work_ack", 1],
  ]);
  Object.assign(win, {
    __TAURI_INTERNALS__: {
      invoke: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "custom_provider_register") return args.provider;
        if (name === "custom_provider_profile_add") return args.profile;
        const reply = replies.get(name);
        if (reply instanceof Error) throw reply;
        if (!replies.has(name)) throw new Error(`Command ${name} not found`);
        return reply;
      },
    },
  });
  const channels: MessageChannel[] = [];
  class TestChannel extends MessageChannel {
    constructor() {
      super();
      channels.push(this);
    }
  }
  const globals = {
    MessageChannel: TestChannel,
    window: win,
    isTauri: native,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    ...globals,
    ...Object.fromEntries(
      [
        "document",
        "location",
        "navigator",
        "localStorage",
        "getComputedStyle",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "DocumentFragment",
        "HTMLElement",
        "HTMLInputElement",
        "HTMLSelectElement",
        "HTMLButtonElement",
        "HTMLFormElement",
        "Element",
        "Node",
        "MutationObserver",
        "KeyboardEvent",
        "MouseEvent",
        "CustomEvent",
        "Event",
        "SVGElement",
      ].map((key) => [key, win[key]]),
    ),
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const file = join(directory, "bundle.mjs");
  const cleanup: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const dispose of cleanup) await dispose();
    win.close();
    for (const channel of channels) {
      channel.port1.close();
      channel.port2.close();
    }
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    rmSync(directory, { recursive: true, force: true });
  });
  await build({
    stdin: {
      resolveDir: resolve(import.meta.dirname, ".."),
      loader: "tsx",
      contents: `
      import React,{act} from "react";
      import {createRoot} from "react-dom/client";
      export {act};
      export {CustomProviderRegistry} from "./src/components/custom-provider-registry";
      export {MultiProfileSwitcher} from "./src/components/multi-profile-switcher";
      export * from "./src/components/session-banners";
      export {p2} from "./src/lib/p2-commands";
      export const root=createRoot(document.querySelector("main"));
      export const render=(view,props)=>act(async()=>root.render(React.createElement(view,props)));
    `,
    },
    plugins: [
      {
        name: "select-control",
        setup(builder) {
          builder.onResolve({ filter: /^\.\/ui\/select$/ }, () => ({
            path: "select",
            namespace: "fixture",
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            loader: "tsx",
            resolveDir: resolve(import.meta.dirname, ".."),
            contents: `
        export function Select({label,value,options,onValueChange,disabled}) {
          return <select aria-label={label} value={value} disabled={disabled} onChange={e=>onValueChange(e.target.value)}>
            {options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        }
      `,
          }));
        },
      },
    ],
    alias: { "@": resolve(import.meta.dirname, "../src") },
    bundle: true,
    format: "esm",
    outfile: file,
    jsx: "automatic",
    loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"test"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
  });
  const ui = await import(pathToFileURL(file).href);
  cleanup.push(() => ui.act(() => ui.root.unmount()));
  const input = async (label: string, value: string) => {
    const element = Array.from(win.document.querySelectorAll("label"))
      .find((l) => l.textContent?.includes(label))
      ?.querySelector("input");
    assert.ok(element, label);
    await ui.act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set?.call(
        element,
        value,
      );
      element.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
  };
  const click = async (selector: string) => {
    const element = win.document.querySelector<HTMLElement>(selector);
    assert.ok(element, selector);
    await ui.act(async () => element.click());
  };
  return { ui, win, calls, replies, input, click, text: () => win.document.body.textContent ?? "" };
}

test("registry loads native providers, checks capabilities and saves aliases in profiles", async (t) => {
  const { ui, text, calls, input, click, win } = await setup(t);
  await ui.render(ui.CustomProviderRegistry, {});
  assert.match(text(), /Local/);
  assert.match(text(), /Vision unavailable/);
  assert.deepEqual(calls.find((c) => c.name === "custom_provider_check_capabilities")?.args, {
    providerId: "local",
    request: { tools: true, vision: true, codeMode: true },
  });
  await input("표시 이름", "Example");
  await input("Base URL", "https://example.invalid/v1");
  await input("모델 ID", "sample");
  await input("Vault 키 별칭", "team.model");
  await click(".custom-provider-submit button");
  const saved = calls.find((c) => c.name === "custom_provider_register")?.args
    .provider as typeof provider;
  assert.ok(saved?.id);
  assert.deepEqual(saved, {
    id: saved.id,
    label: "Example",
    kind: "open_ai_compatible",
    baseUrl: "https://example.invalid/v1",
    defaultModel: "sample",
    capabilities: {
      supportsTools: true,
      supportsVision: true,
      supportsCodeMode: false,
      isLocal: false,
    },
  });
  const profile = calls.find((c) => c.name === "custom_provider_profile_add")?.args
    .profile as (typeof profiles)[number];
  assert.equal(profile.providerId, saved.id);
  assert.equal(profile.vaultKeyAlias, "team.model");
  assert.equal(win.localStorage.getItem("t2e.custom-llm-providers"), null);
  await click('[aria-label="Example 삭제"]');
  assert.deepEqual(calls.find((c) => c.name === "custom_provider_delete")?.args, {
    providerId: saved.id,
  });
});

test("profile switch keeps pinned selection and shows the backend session count", async (t) => {
  const { ui, win, calls, text } = await setup(t);
  await ui.render(ui.MultiProfileSwitcher, {
    runner: "Local",
    providerId: "local",
    orgId: "alpha",
    pinnedProfileId: "first",
  });
  assert.deepEqual(calls[0]?.args, { providerId: "local", orgId: "alpha" });
  const select = win.document.querySelector("select");
  assert.ok(select);
  await ui.act(async () => {
    select.value = "next";
    select.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
  assert.deepEqual(calls.find((c) => c.name === "custom_provider_profile_switch")?.args, {
    providerId: "local",
    profileId: "next",
    orgId: "alpha",
  });
  assert.equal(select.value, "next");
  assert.match(text(), /고정 적용.*first/);
  assert.match(text(), /새 실행부터.*4개/);
});

test("interrupted work remains visible on ack failure and clears after successful retry", async (t) => {
  const { ui, calls, replies, text, click } = await setup(t);
  await ui.render(ui.InterruptedWorkBanner, { thread: "t" });
  assert.match(text(), /Check build/);
  replies.set("jobs_interrupted_work_ack", new Error("offline"));
  await click(".is-interrupted button");
  assert.match(text(), /Check build/);
  replies.set("jobs_interrupted_work_ack", 1);
  replies.set("jobs_interrupted_work_list", []);
  await click(".is-interrupted button");
  assert.deepEqual(calls.find((c) => c.name === "jobs_interrupted_work_ack")?.args, {
    thread: "t",
    jobIds: ["job"],
  });
  assert.doesNotMatch(text(), /Check build/);
  await ui.render(ui.BuildLockBanner, { thread: "t" });
  assert.match(text(), /cargo test/);
  assert.deepEqual(calls.at(-1)?.args, { thread: "t" });
});

test("standalone and injected controls do not issue native requests", async (t) => {
  const { ui, calls, win } = await setup(t, false);
  await ui.render(ui.CustomProviderRegistry, {});
  await ui.render(ui.InterruptedWorkBanner, { thread: "t" });
  await ui.p2.customProvidersList();
  Object.assign(globalThis, { isTauri: true });
  await ui.render(ui.CustomProviderRegistry, { providers: [], onChange: () => {} });
  await ui.render(ui.MultiProfileSwitcher, {
    runner: "codex",
    profiles: [],
    onSelectGlobal: () => {},
  });
  await ui.render(ui.InterruptedWorkBanner, { thread: "t", items: [], onDismiss: () => {} });
  assert.ok(!win.document.querySelector(".is-interrupted"));
  assert.deepEqual(calls, []);
});

test("typed board, ranking and batch adapters preserve Rust payload keys and optional reads", async (t) => {
  const { ui, calls, replies } = await setup(t);
  const { p2 } = ui;
  const ref = { thread: "t", boardId: "board" };
  const candidate = { id: "n", org_scope: "alpha", target: "notice", samples: 3, successes: 2 };
  const steps = [{ id: "a", tool: "git_status", args: {} }];
  await p2.swarmBoardCreate({ ...ref, title: "Plan" });
  await p2.swarmBoardClaimTask({ ...ref, taskId: "x", leaseSeconds: 90 });
  await p2.swarmBoardCompleteTask({ ...ref, taskId: "x", summary: "Done" });
  await p2.swarmBoardPostMessage({ ...ref, messageId: "m", body: "Done", mentions: ["owner"] });
  await p2.swarmBoardUnreadMentions(ref);
  await p2.skillImprovementScoreCandidates("t", [candidate]);
  await p2.codemodeBatchPreflight(steps);
  assert.deepEqual(calls, [
    { name: "swarm_board_create", args: { ...ref, title: "Plan" } },
    { name: "swarm_board_claim_task", args: { ...ref, taskId: "x", leaseSeconds: 90 } },
    { name: "swarm_board_complete_task", args: { ...ref, taskId: "x", summary: "Done" } },
    {
      name: "swarm_board_post_message",
      args: { ...ref, messageId: "m", body: "Done", mentions: ["owner"] },
    },
    { name: "swarm_board_unread_mentions", args: ref },
    { name: "skill_improvement_score_candidates", args: { thread: "t", candidates: [candidate] } },
    { name: "codemode_batch_preflight", args: { steps } },
  ]);
  replies.delete("custom_providers_list");
  assert.equal(await p2.customProvidersList(), undefined);
  replies.set("custom_providers_list", new Error("database busy"));
  await assert.rejects(p2.customProvidersList(), /database busy/);
});

test("an empty interrupted prompt still allows acknowledging all job ids", async (t) => {
  const { ui, calls, replies, click, text } = await setup(t);
  replies.set("jobs_interrupted_work_list", [
    { jobId: "a", kind: "delegated", prompt: "", reason: "app_restarted" },
    { jobId: "b", kind: "chat", prompt: "Review", reason: "app_restarted" },
  ]);
  await ui.render(ui.InterruptedWorkBanner, { thread: "owner" });
  assert.match(text(), /2건/);
  replies.set("jobs_interrupted_work_list", []);
  replies.set("jobs_interrupted_work_ack", 2);
  await click(".session-banner-head button");
  assert.deepEqual(calls.find((c) => c.name === "jobs_interrupted_work_ack")?.args, {
    thread: "owner",
    jobIds: ["a", "b"],
  });
  assert.doesNotMatch(text(), /Review/);
});

test("a malformed vault alias is rejected before creating an incomplete provider", async (t) => {
  const { ui, calls, input, click, win } = await setup(t);
  await ui.render(ui.CustomProviderRegistry, {});
  await input("표시 이름", "Example");
  await input("모델 ID", "demo");
  await input("Vault 키 별칭", "invalid alias");
  await click(".custom-provider-submit button");
  assert.ok(win.document.querySelector('[role="alert"]'));
  assert.ok(!calls.some((c) => c.name === "custom_provider_register"));
});
