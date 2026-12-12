import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const local = {
  id: "sample",
  label: "Local sample",
  defaultModel: "demo",
  kind: "local_ollama",
  capabilities: {
    supportsVision: false,
    supportsCodeMode: false,
    supportsTools: true,
    isLocal: true,
  },
};
const profiles = ["first", "second"].map((id, index) => ({
  id,
  label: id,
  providerId: local.id,
  orgId: "personal",
  isActive: index === 0,
  vaultKeyAlias: "fixture.alias",
}));

async function mount(t: TestContext, native = true) {
  const folder = mkdtempSync(join(tmpdir(), "t2e-model-"));
  const file = join(folder, "fixture.mjs");
  const dom = new JSDOM("<main></main>", { url: "https://fixture.invalid" });
  const win = dom.window;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const replies = new Map<string, unknown>([
    ["custom_providers_list", [local]],
    ["custom_provider_profiles_list", profiles],
    ["workspace_mutate", null],
    ["workspace_run", null],
  ]);
  Object.assign(win, {
    __TAURI_INTERNALS__: {
      invoke: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        const response = replies.get(name);
        if (response instanceof Error) throw response;
        if (!replies.has(name)) throw Error(`Command ${name} not found`);
        return response;
      },
    },
  });
  const channels: MessageChannel[] = [];
  class Channel extends MessageChannel {
    constructor() {
      super();
      channels.push(this);
    }
  }
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: win,
    document: win.document,
    navigator: win.navigator,
    location: win.location,
    localStorage: win.localStorage,
    isTauri: native,
    MessageChannel: Channel,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const task of cleanup) await task();
    win.close();
    for (const c of channels) {
      c.port1.close();
      c.port2.close();
    }
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
    rmSync(folder, { recursive: true, force: true });
  });
  const mocks: Record<string, string> = {
    "ui/select":
      "export function Select({label,value,disabled,options,onValueChange}){return <select aria-label={label} disabled={disabled} value={value} onChange={e=>onValueChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select>}",
    "ui/popover":
      "export const Popover=({children})=><>{children}</>,PopoverContent=Popover,PopoverTrigger=Popover;",
    "ui/button": "export const Button=({children})=><button>{children}</button>",
    "ui/toast": "export const appToast={},notifyFailure=()=>{};",
    "lib/runner-profiles":
      "export const useRunnerProfiles=()=>({}),activateRunnerProfile=()=>{},displayProfileMeta=()=>{},filterVisibleProfiles=()=>[];",
    "lib/workspace": "export const nativeWorkspace=globalThis.isTauri,call=async()=>[];",
    "lib/signals": "export const signals={runnerProfilesChange:{useOn(){}}};",
    "lib/host-events": "export const useHostEvent=()=>{};",
    "lib/hide-mode": "export const useHide=()=>({});",
    orgs: "export const ORGS=[];",
  };
  await build({
    stdin: {
      loader: "tsx",
      resolveDir: resolve(import.meta.dirname, ".."),
      contents: `
    import React,{act,useState} from "react";
    import {createRoot} from "react-dom/client";
    import {ModelSettings} from "./src/components/model-settings";
    export {startConversation} from "./src/lib/host-chat";
    export {act};
    import {useChatRoute} from "./src/components/model-settings";
    function Restored({id}){
      const route=useChatRoute({id,provider:"claude"},"claude","personal");
      return <p>{route.selection?.customProfileId || "built-in"}</p>;
    }
    export const restore=(id)=>act(async()=>root.render(<Restored id={id}/>));
    export let selection;
    function Composer(){
      const [current,change]=useState({model:"opus",effort:""});
      selection=current;
      return <ModelSettings compact openRequest={1} provider="claude" orgId="personal" {...current} onChange={change}/>;
    }
    export const root=createRoot(document.querySelector("main"));
    export const render=()=>act(async()=>root.render(<Composer/>));`,
    },
    plugins: [
      {
        name: "controls",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, ({ path }) => {
            const match = Object.keys(mocks).find((key) => path.endsWith(`/${key}`));
            if (match) return { path: match, namespace: "fixture" };
          });
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
            contents: mocks[path],
            loader: "tsx",
            resolveDir: resolve(import.meta.dirname, ".."),
          }));
        },
      },
    ],
    alias: { "@": resolve(import.meta.dirname, "../src") },
    bundle: true,
    format: "esm",
    jsx: "automatic",
    outfile: file,
    loader: { ".css": "empty", ".svg": "dataurl" },
    define: { "process.env.NODE_ENV": '"test"', "import.meta.env.DEV": "false" },
  });
  const ui = await import(pathToFileURL(file).href);
  cleanup.push(() => ui.act(() => ui.root.unmount()));
  async function select(label: string, value: string) {
    const field = win.document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    assert.ok(field, label);
    assert.ok(
      Array.from(field.options).some((option) => option.value === value),
      value,
    );
    await ui.act(async () => {
      field.value = value;
      field.dispatchEvent(new win.Event("change", { bubbles: true }));
    });
  }
  const send = async (selection: Record<string, unknown>) =>
    ui.startConversation(false, {
      sessionId: "thread",
      clientMessageId: "request",
      prompt: "hello",
      provider: "claude",
      ...selection,
    });
  return { ui, calls, select, send, replies, text: () => win.document.body.textContent ?? "" };
}

test("composer loads scoped profiles, warns about limited capabilities and sends only the pinned IDs", async (t) => {
  const { ui, select, text, calls, send } = await mount(t);
  await ui.render();
  assert.match(text(), /Local sample/);
  await select("모델 제공자", "sample");
  assert.match(text(), /Vision/);
  assert.match(text(), /Code Mode/);
  assert.deepEqual(calls.find((c) => c.name === "custom_provider_profiles_list")?.args, {
    providerId: "sample",
    orgId: "personal",
  });
  assert.equal(ui.selection.customProfileId, undefined);
  await select("커스텀 프로필", "second");
  assert.equal(ui.selection.customProfileId, "second");
  assert.equal(ui.selection.customProviderId, "sample");
  await send(ui.selection);
  assert.deepEqual(calls.at(-1), {
    name: "workspace_run",
    args: {
      request: { id: "thread", text: "hello", request: "request" },
      options: {
        runner: "claude",
        model: "demo",
        effort: null,
        attachments: [],
        customProviderId: "sample",
        customProfileId: "second",
      },
    },
  });
  assert.ok(!JSON.stringify(calls).includes("fixture.alias"));
  await select("모델 제공자", "");
  assert.equal(ui.selection.customProviderId, undefined);
  assert.equal(ui.selection.customProfileId, undefined);
  assert.equal(ui.selection.model, "opus");
});

test("workspace_run passes an explicit Code Mode flag without forwarding arbitrary credentials", async (t) => {
  const { send, calls } = await mount(t);
  await send({ model: "opus", enableCodeMode: true, apiKey: "blocked", vaultKeyAlias: "ignored" });
  assert.deepEqual(calls.at(-1)?.args.options, {
    runner: "claude",
    model: "opus",
    effort: null,
    attachments: [],
    enableCodeMode: true,
  });
});

test("browser keeps the built-in model controls without calling native commands", async (t) => {
  const { ui, text, calls } = await mount(t, false);
  await ui.render();
  assert.match(text(), /Opus/);
  assert.doesNotMatch(text(), /Local sample/);
  assert.equal(calls.length, 0);
});

test("reopening a thread restores its pin without leaking it to another conversation", async (t) => {
  const { ui, replies, text } = await mount(t);
  replies.set("workspace_query", {
    lastRun: {
      runner: "claude",
      model: "demo",
      customProviderId: "sample",
      customProfileId: "second",
    },
  });
  await ui.restore("saved");
  assert.equal(text(), "second");
  replies.set("workspace_query", { lastRun: { runner: "claude", model: "opus" } });
  await ui.restore("other");
  assert.equal(text(), "built-in");
});
