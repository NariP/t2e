import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { bundleUi, mountDesktop } from "../../tests/support/ui.mjs";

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

const mocks: Record<string, string> = {
  "ui/select":
    "export function Select({label,value,disabled,options,onValueChange}){return <select aria-label={label} disabled={disabled} value={value} onChange={e=>onValueChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select>}",
  "ui/popover":
    "export const Popover=({children})=><>{children}</>,PopoverContent=Popover,PopoverTrigger=Popover;",
  "ui/button": "export const Button=({children})=><button>{children}</button>",
  "ui/toast": "export const appToast={},notifyFailure=()=>{};",
  "lib/runner-profiles":
    "export const useRunnerProfiles=()=>({}),runnerProfileSelection=()=>({effectiveProfile:null});",
  "lib/workspace": "export const nativeWorkspace=globalThis.isTauri,call=async()=>[];",
  "lib/signals": "export const signals={runnerProfilesChange:{useOn(){}}};",
  "lib/host-events": "export const useHostEvent=()=>{};",
  "lib/hide-mode": "export const useHide=()=>({});",
  orgs: "export const ORGS=[];",
};
const bundle = bundleUi(
  `
    import React,{act,useState} from "react";
    import {createRoot} from "react-dom/client";
    import {ModelSettings} from "./components/model-settings";
    import {startConversation} from "./lib/host-chat";
    import {useChatRoute} from "./components/model-settings";
    window.IS_REACT_ACT_ENVIRONMENT = true;
    function Restored({id}){
      const route=useChatRoute({id,provider:"claude"},"claude","personal");
      return <p>{route.selection?.customProfileId || "built-in"}</p>;
    }
    let selection;
    function Composer(){
      const [current,change]=useState({model:"opus",effort:""});
      selection=current;
      return <ModelSettings compact openRequest={1} provider="claude" orgId="personal" {...current} onChange={change}/>;
    }
    const root=createRoot(document.getElementById("root"));
    window.ui = {
      act,
      root,
      startConversation,
      restore: (id)=>act(async()=>root.render(<Restored id={id}/>)),
      render: ()=>act(async()=>root.render(<Composer/>)),
      get selection() { return selection; },
    };`,
  {
    development: true,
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
  },
);

async function mount(t: TestContext, native = true) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const replies = new Map<string, unknown>([
    ["custom_providers_list", [local]],
    ["custom_provider_profiles_list", profiles],
    ["workspace_mutate", null],
    ["workspace_run", null],
  ]);
  const view = mountDesktop(
    await bundle,
    {
      invoke: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args: structuredClone(args) });
        const response = replies.get(name);
        if (response instanceof Error) throw response;
        if (!replies.has(name)) throw Error(`Command ${name} not found`);
        return response;
      },
    },
    {
      configureWindow: (window: { isTauri: boolean }) => {
        window.isTauri = native;
      },
    },
  );
  const win = view.doc.defaultView;
  const { ui } = win;
  t.after(async () => {
    await ui.act(() => ui.root.unmount());
    view.close();
  });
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
