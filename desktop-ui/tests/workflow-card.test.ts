import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("workflow auto mode updates immediately and keeps the same card after the response", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {WorkflowCard} from "./components/chat-blocks/workflow";
        createRoot(document.getElementById("root")).render(
          <WorkflowCard id="run" thread="thread" projectId="project" canExecute />
        );
      `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    alias: { "@": src },
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "workflow-fixture",
        setup(builder) {
          builder.onResolve(
            { filter: /^@\/lib\/workspace$|^\.\.\/media-thumbs$|^\.\/markdown$/ },
            ({ path }) => ({
              path,
              namespace: "fixture",
            }),
          );
          const fixtures: Record<string, string> = {
            "../media-thumbs":
              "export const MediaThumb = ({item}) => <i className='thumb'>{item.name}</i>;",
            "./markdown": "export const ChatMarkdown = ({text}) => <p>{text}</p>;",
            "@/lib/workspace": `
          const initial={id:"run",title:"예제",state:"done",completed:1,total:1,count:0,
            itemsTotal:0,auto:false,canToggle:true,items:[],approvals:[],risks:[],steps:[],
            results:[{id:"r",outputs:[{digest:"d",name:"film.png"}]},{id:"s",output:"rendered"}]};
          export function call(_,args) {
            if(args.request.action==="status")return Promise.resolve(initial);
            window.requested=args.request;
            return new Promise(resolve => window.confirmWorkflow=()=>resolve({...initial,auto:true}));
          }
        `,
          };
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
            resolveDir: src,
            loader: "tsx",
            contents: fixtures[path],
          }));
        },
      },
    ],
  });
  const view = mountDesktop(result.outputFiles[0]?.text ?? "", {});
  t.after(() => view.close());
  const selector = '[role="switch"][aria-checked="false"]';
  const control = await view.find(
    () => view.doc.querySelector<HTMLButtonElement>(selector),
    "switch",
  );
  const card = control.closest("section");
  assert.equal(view.doc.querySelector('[aria-label="결과"] .thumb')?.textContent, "film.png");
  assert.match(view.doc.querySelector('[aria-label="결과"]')?.textContent ?? "", /rendered/u);
  control.click();
  await view.find(() => control.getAttribute("aria-checked") === "true", "optimistic switch");
  assert.equal(control.disabled, true);
  const fixture = view.doc.defaultView as (Window & { confirmWorkflow?: () => void }) | null;
  assert.ok(fixture?.confirmWorkflow);
  fixture.confirmWorkflow();
  await view.find(() => !control.disabled, "saved switch");
  assert.equal(control.getAttribute("aria-checked"), "true");
  assert.ok(view.doc.querySelector('[role="switch"]')?.closest("section") === card);
});
