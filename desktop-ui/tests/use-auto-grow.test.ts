import assert from "node:assert/strict";
import test from "node:test";
import { bundleUi, mountDesktop } from "../../tests/support/ui.mjs";

test("single line typing avoids mirror layout while wrapping grows and clears", async (t) => {
  const code = await bundleUi(`
    import {flushSync} from "react-dom";
    import {createRoot} from "react-dom/client";
    import {useAutoGrow} from "./lib/use-auto-grow";
    import {useRef} from "react";
    const root=createRoot(document.getElementById("root"));
    function Field({value}){
      const ref=useRef(null);
      useAutoGrow(ref,value);
      return <textarea ref={ref} value={value} readOnly style={{fontSize:"16px",lineHeight:"20px",padding:0,border:0}}/>;
    }
    window.show=value=>flushSync(()=>root.render(<Field value={value}/>));
  `);
  let resizeCallback: ((entries: { contentRect: { width: number } }[]) => void) | undefined;
  let boxWidth = 800;
  const view = mountDesktop(
    code,
    {},
    {
      configureWindow(w) {
        w.ResizeObserver = class {
          cb: (entries: { contentRect: { width: number } }[]) => void;
          constructor(cb: (entries: { contentRect: { width: number } }[]) => void) {
            this.cb = cb;
            resizeCallback = cb;
          }
          observe() {}
          disconnect() {}
        } as unknown as typeof ResizeObserver;
      },
    },
  );
  t.after(() => view.close());
  const w = view.doc.defaultView;
  const proto = w.HTMLTextAreaElement.prototype;
  let reads = 0;
  let widths = 0;
  Object.defineProperty(proto, "clientWidth", {
    get() {
      widths++;
      return boxWidth;
    },
  });
  proto.getBoundingClientRect = () => new w.DOMRect(0, 0, boxWidth, 20);
  Object.defineProperty(proto, "scrollHeight", {
    get() {
      reads++;
      return Math.max(this.value.split("\n").length, Math.ceil(this.value.length / 50)) * 20;
    },
  });
  w.show("");
  const el = view.doc.querySelector("textarea")!;
  const type = (text: string) => {
    el.value = text;
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
    w.show(text);
  };
  reads = 0;
  widths = 0;
  for (let i = 1; i <= 25; i++) type("x".repeat(i));
  assert.deepEqual([reads, widths], [0, 0]);
  type("a\nb");
  resizeCallback?.([{ contentRect: { width: 800 } }]);
  assert.equal(el.style.height, "40px");
  assert.equal(reads, 1);
  type("a".repeat(500));
  assert.equal(el.style.height, "160px");
  assert.equal(reads, 2);
  boxWidth = 600;
  resizeCallback?.([{ contentRect: { width: 600 } }]);
  assert.equal(reads, 3);
  type("");
  assert.equal(el.style.height, "20px");
  assert.equal(reads, 3);
});
