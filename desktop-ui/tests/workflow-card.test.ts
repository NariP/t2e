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
        const root = createRoot(document.getElementById("root"));
        window.showWorkflowCase = (scenario) => {
          window.workflowCase = scenario;
          root.render(<WorkflowCard key={scenario} id="run" thread="thread" projectId="project" canExecute />);
        };
        window.showWorkflowCase("done");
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
            itemsTotal:0,auto:false,canToggle:true,approvals:[],risks:[],steps:[{id:"execute",round:null,items:[{id:"r",done:true},{id:"plan",plan:{unknown:"branch"}}]}],
            items:[{id:"r",thumbnail:null}],question:null,marks:{},
            results:[{id:"r",outputs:[{digest:"d",name:"film.png"},{name:"report.csv"}]},{id:"s",output:{line:"rendered"},outputs:null}]};
          export function call(_,args) {
            if(args.request.action==="status") {
              if(window.workflowCase === "check") return Promise.resolve({...initial,state:"check",items:[{id:"check",thumbnail:{name:"table.csv"}}]});
              if(window.workflowCase === "ask") return Promise.resolve({...initial,state:"ask",
                question:{key:"answer",text:42,type:"number",choices:[]}});
              return Promise.resolve(initial);
            }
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
  assert.match(view.doc.querySelector('[aria-label="결과"]')?.textContent ?? "", /report\.csv/u);
  control.click();
  await view.find(() => control.getAttribute("aria-checked") === "true", "optimistic switch");
  assert.equal(control.disabled, true);
  const fixture = view.doc.defaultView as
    | (Window & { confirmWorkflow?: () => void; showWorkflowCase?: (value: string) => void })
    | null;
  assert.ok(fixture?.confirmWorkflow);
  fixture.confirmWorkflow();
  await view.find(() => !control.disabled, "saved switch");
  assert.equal(control.getAttribute("aria-checked"), "true");
  assert.ok(view.doc.querySelector('[role="switch"]')?.closest("section") === card);
  const showCase = fixture.showWorkflowCase;
  assert.ok(showCase);
  showCase("check");
  await view.find(
    () => view.doc.querySelector('[aria-label="확인할 항목"]')?.textContent?.includes("table.csv"),
    "check item with file name",
  );
  assert.match(view.doc.body.textContent ?? "", /선택 저장/u);
  showCase("ask");
  await view.find(
    () => [...view.doc.querySelectorAll("strong")].some((element) => element.textContent === "42"),
    "numeric question",
  );
  assert.match(view.doc.body.textContent ?? "", /멈추기/u);
});
