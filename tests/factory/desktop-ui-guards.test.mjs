import assert from "node:assert/strict";
import test from "node:test";
import {
  MOVED_PARTS_BUDGET,
  guardVerdict,
  inspectDesktopUi,
  inspectSource,
} from "../../scripts/desktop-ui-guards.mjs";

const messages = (file, code) => inspectSource(file, code).map((p) => p.message);

test("components keep try, raw effects, browser storage and raw fields out of render code", () => {
  const broken = `
    import { toast } from "sonner";
    export function Panel() {
      try { localStorage.getItem("x"); } catch {}
      window.addEventListener("focus", () => {});
      setInterval(() => {}, 1000);
      window.dispatchEvent(new Event("x"));
      call("session_git", {});
      return <input/>;
    }`;
  const found = messages("components/panel.tsx", broken);
  for (const pattern of [
    /^sonner/,
    /^try inside Panel/,
    /^localStorage/,
    /window\/document/,
    /timers/,
    /signals/,
    /session_git/,
    /<input>/,
  ])
    assert.ok(
      found.some((m) => pattern.test(m)),
      `missing ${pattern}: ${found.join(" | ")}`,
    );
});

test("the shared homes and safe forms pass", () => {
  const safe = `
    import { useWindowEvent } from "../lib/use-event";
    import { Input } from "./ui/input";
    function helper() { try { return 1; } catch { return 0; } }
    export function Panel({ localStorage }) {
      useWindowEvent("focus", () => {});
      return <Input value={String(helper() + localStorage)}/>;
    }`;
  assert.deepEqual(messages("components/panel.tsx", safe), []);
  assert.deepEqual(messages("lib/stored.ts", "localStorage.getItem('x')"), []);
  assert.deepEqual(messages("lib/session-git.ts", "call('session_git',{})"), []);
  assert.deepEqual(messages("components/youtube-panel.tsx", "setInterval(()=>{},400)"), []);
  assert.deepEqual(messages("components/ui/button.tsx", "export const B=()=> <button/>"), []);
});

test("the desktop UI has no guard problems beyond the known findings in moved t2e parts", async () => {
  assert.deepEqual(guardVerdict(await inspectDesktopUi()).failing, []);
});

test("moved t2e parts may keep their known guard findings but never add one, while the original screens allow none", () => {
  const moved = (n) =>
    Array.from({ length: n }, (_, i) => ({ file: "features/a.tsx", line: i, message: "m" }));
  const original = { file: "components/b.tsx", line: 1, message: "m" };
  assert.deepEqual(guardVerdict(moved(MOVED_PARTS_BUDGET)).failing, []);
  assert.equal(guardVerdict(moved(MOVED_PARTS_BUDGET)).known, MOVED_PARTS_BUDGET);
  assert.equal(guardVerdict(moved(MOVED_PARTS_BUDGET + 1)).failing.length, MOVED_PARTS_BUDGET + 1);
  assert.deepEqual(guardVerdict([original]).failing, [original]);
});
