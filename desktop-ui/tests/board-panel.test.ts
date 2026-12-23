import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const stubs: Record<string, string> = {
  bots: `
    const bot={id:"bot-1",name:"Release bot",chatSessionId:"bot-chat",sessionIds:["task-1","task-2"]};
    const sessions=[{id:"task-1"},{id:"task-2"}];
    export const useBotViewOfChat=id=>id==="bot-chat"?{loaded:true,bot,sessions}:{loaded:true,sessions:[]};
    export const useSyncedProjects=()=>[{id:"repo",name:"Demo"}];
  `,
  capture: "export const openCaptureSource=source=>{window.opened=source};",
  tasks: `
    export const BotTaskBoard=({bot,sessions,projects,onOpen})=>
      <button type="button" onClick={()=>onOpen(sessions[0])}>{[bot.name,sessions.length,projects.length].join("|")}</button>;
  `,
  swarm: "export const SwarmBoardPanel=({scope})=><p>collab {scope}</p>;",
};
const routes: [RegExp, string][] = [
  [/^@\/lib\/bots$/, "bots"],
  [/^@\/lib\/capture-records$/, "capture"],
  [/bot-task-board$/, "tasks"],
  [/swarm-board-panel$/, "swarm"],
];

async function bundle() {
  const dir = resolve(import.meta.dirname, "..");
  const result = await build({
    stdin: {
      resolveDir: dir,
      loader: "tsx",
      contents: `
   import {createRoot} from "react-dom/client";
   import {flushSync} from "react-dom";
   import {BoardPanel} from "./src/components/board-panel";
   const root=createRoot(document.querySelector("#root"));
   window.showPanel = scope=>flushSync(()=>root.render(<BoardPanel scope={scope}/>));
  `,
    },
    plugins: [
      {
        name: "stubs",
        setup(builder) {
          for (const [filter, path] of routes)
            builder.onResolve({ filter }, () => ({ path, namespace: "stub" }));
          builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "jsx",
            resolveDir: dir,
          }));
        },
      },
    ],
    alias: { "@": resolve(dir, "src") },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}

async function panel(t: TestContext, scope: string) {
  const view = mountDesktop(await bundle(), {
    async invoke(name: string) {
      throw new Error(`Unexpected IPC ${name}`);
    },
  });
  t.after(() => view.close());
  view.doc.defaultView.showPanel(scope);
  return view;
}

test("/board in a bot conversation shows that bot's task board", async (t) => {
  const view = await panel(t, "alpha:project:none:bot-chat");
  assert.equal(view.doc.querySelector("h2")?.textContent, "Release bot 작업 보드");
  const board = view.doc.querySelector("button");
  assert.equal(board?.textContent, "Release bot|2|1");
  assert.equal(view.doc.body.textContent?.includes("collab"), false);
  board?.click();
  assert.deepEqual({ ...view.doc.defaultView.opened }, { sessionId: "task-1", messageId: "" });
});

test("/board in a project conversation still shows the collaboration board", async (t) => {
  const scope = "alpha:project:repo:thread-a";
  const view = await panel(t, scope);
  assert.equal(view.doc.querySelector("p")?.textContent, `collab ${scope}`);
  assert.ok(!view.doc.querySelector("button"));
});
