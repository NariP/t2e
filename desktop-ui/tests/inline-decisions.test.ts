import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { type Page, chromium } from "playwright-core";
import { buildUi as build, renderComponent } from "../../tests/support/ui.mjs";
import {
  type DecisionEntry,
  decisionEntries,
  placeDecisions,
  receiptText,
} from "../src/lib/decision-timeline.ts";
import type { Approval, DecisionRecord } from "../src/lib/workspace.ts";

const src = resolve(import.meta.dirname, "../src");
const component = (file: string) => readFileSync(resolve(src, "components", file), "utf8");
const record = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: "d",
  thread: "s",
  kind: "approval",
  state: "answered",
  answer: "approve",
  prompt: "Run build\ncargo build",
  plan: false,
  after: 2,
  ...over,
});
const approval = (id = "d"): Approval => ({
  id,
  kind: "approval",
  title: "Run build",
  details: "",
});

test("answered cards collapse to one-line receipts that say what happened", () => {
  const cases: [Partial<DecisionRecord>, string][] = [
    [{}, "✓ 실행됨 · 이번만 허용 — Run build"],
    [{ answer: "approve_run" }, "✓ 실행됨 · 이 작업 동안 허용 — Run build"],
    [{ plan: true, prompt: "Publish plan\nsteps" }, "✓ 계획 승인 — Publish plan"],
    [{ state: "denied", answer: "deny" }, "✕ 거절됨 — Run build"],
    [{ state: "denied", answer: "expired" }, "만료됨 — Run build"],
    [{ kind: "loginCode", state: "expired", answer: "", prompt: "Code" }, "만료됨 — Code"],
    [{ kind: "question", prompt: "Which tone?", answer: "Friendly" }, "답변: Friendly"],
    [
      { kind: "question", prompt: "Pick", answer: '{"Tone?":"Calm","Size?":"Short"}' },
      "답변: Calm, Short",
    ],
    [{ kind: "question", prompt: "Pick", answer: "deny" }, "✕ 거절됨 — Pick"],
    [{ kind: "loginCode", state: "filled", answer: "", prompt: "Sign in" }, "✓ 입력됨 — Sign in"],
    [
      { kind: "gitConnection", prompt: "Connect GitHub", answer: "" },
      "✓ GitHub 연결됨 — Connect GitHub",
    ],
  ];
  for (const [over, text] of cases) assert.equal(receiptText(record(over)), text);
  assert.equal(
    receiptText(record({ kind: "question", answer: "x".repeat(200) })).length,
    "답변: ".length + 80,
  );
});

test("cards keep their place between messages and unplaced pending cards go last", () => {
  const entries = decisionEntries(
    [
      record({ id: "early", after: 1 }),
      record({ id: "open", after: 3, state: "pending", answer: "" }),
      record({ id: "gone", after: 3, state: "pending", answer: "" }),
      record({ id: "task", thread: "child", after: 2 }),
    ],
    [
      { approval: approval("open"), sessionId: "s" },
      { approval: approval("new"), sessionId: "s" },
    ],
  );
  assert.deepEqual(
    entries.map((e) => [e.id, e.sessionId, !!e.approval, e.after]),
    [
      ["early", "s", false, 1],
      ["open", "s", true, 3],
      ["task", "child", false, 2],
      ["new", "s", true, null],
    ],
  );
  type Row = { key: string; id?: string };
  const rows: Row[] = [
    { key: "m1", id: "1" },
    { key: "notice", id: undefined },
    { key: "m3", id: "3" },
    { key: "live", id: "live:run" },
  ];
  const placed = placeDecisions<Row>(
    rows,
    (row) => row.id,
    entries,
    (entry: DecisionEntry) => ({ key: entry.key }),
  );
  assert.deepEqual(
    placed.map((row) => row.key),
    [
      "m1",
      "notice",
      "decision:early",
      "decision:task",
      "m3",
      "decision:open",
      "live",
      "decision:new",
    ],
  );
  const first = placeDecisions<Row>(
    rows,
    (row) => row.id,
    [{ key: "top", id: "top", sessionId: "s", after: 0, record: record() }],
    (entry) => ({ key: entry.key }),
  );
  assert.equal(first[0]?.key, "top");
});

test("a receipt expands its original details read-only", async (t) => {
  const view = await renderComponent(t, {
    setup: `
      import { DecisionRenderer, DecisionSlot } from "./components/inline-decisions";
      const entry = { key: "decision:d", id: "d", sessionId: "s", after: 1, record: ${JSON.stringify(
        record({ answer: "approve_run" }),
      )} };
      const pending = { key: "decision:p", id: "p", sessionId: "child", after: 1, approval: ${JSON.stringify(
        approval("p"),
      )} };
    `,
    component: `<>
      <DecisionSlot entry={entry} />
      <DecisionRenderer value={(a, session) => <article className="approval-card">{a.title} @ {session}</article>}>
        <DecisionSlot entry={pending} from="Project · Task" />
      </DecisionRenderer>
    </>`,
  });
  const line = view.screen.getByRole("button", { name: /이 작업 동안 허용/u });
  assert.equal(line.getAttribute("aria-expanded"), "false");
  assert.equal(line.textContent, "✓ 실행됨 · 이 작업 동안 허용 — Run build");
  await view.user.click(line);
  assert.equal(line.getAttribute("aria-expanded"), "true");
  const details = view.doc.querySelector(".decision-receipt-details");
  assert.match(details?.textContent ?? "", /Run build[\s\S]*cargo build/u);
  assert.equal(details?.querySelectorAll("button,input,textarea").length, 0);
  assert.equal(view.doc.querySelector(".approval-card")?.textContent, "Run build @ child");
  assert.equal(view.doc.querySelector(`[data-decision="p"] p`)?.textContent, "Project · Task");
});

test("every surface passes its pending card into the transcript instead of a dock", () => {
  assert.equal(existsSync(resolve(src, "components/pending-dock.tsx")), false);
  assert.equal(existsSync(resolve(src, "components/bot-task-approvals.tsx")), false);
  for (const file of ["project-workspace.tsx", "today-workspace.tsx", "remote-app.tsx"]) {
    const code = component(file);
    assert.doesNotMatch(code, /PendingDock|BotTaskApprovals|approvals\.map/u, file);
    assert.match(code, /(?:<DecisionRenderer\s+value|renderDecision)=\{\(a, \w+\) =>/u, file);
  }
  assert.match(
    component("remote-transcript.tsx"),
    /<DecisionRenderer value=\{renderDecision\}>\s*<VirtualMessages/su,
  );
  const timeline = component("virtual-messages.tsx");
  assert.match(
    timeline,
    /<DecisionSlot\s+entry=\{row\.decision\}[^>]*release=\{messages\.length\}/u,
  );
  assert.match(
    component("project-workspace.tsx"),
    /header=\{\s*(?:<>\s*\{)?follow\.away && \(\s*<LatestMessageButton\s+className="transcript-latest"/u,
  );
  assert.match(
    component("today-workspace.tsx"),
    /className="today-composer-dock">\s*\{conversation && follow\.away && \(\s*<LatestMessageButton className="transcript-latest"/u,
  );
  assert.match(
    component("remote-transcript.tsx"),
    /<LatestMessageButton className="remote-latest"/u,
  );
});

let harness: Promise<string> | undefined;
function bundle() {
  harness ??= build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {flushSync} from "react-dom";
        import {useRef, useState} from "react";
        import {useVirtualizer} from "@tanstack/react-virtual";
        import {DecisionRenderer, DecisionSlot} from "./components/inline-decisions";
        import {useTranscriptFollow} from "./lib/reading-positions";
        const approval = {id: "d", kind: "approval", title: "Run build", details: ""};
        const record = {id: "d", thread: "s", kind: "approval", state: "answered", answer: "approve", prompt: "Run build\\ncargo build", plan: false, after: 30};
        function Harness() {
          const scroll = useRef(null);
          const stick = useRef(true);
          const [phase, setPhase] = useState("none");
          const [count, setCount] = useState(30);
          window.phase = p => flushSync(() => setPhase(p));
          window.more = n => flushSync(() => setCount(n));
          const messages = Array.from({length: count}, (_, i) => ({key: "m" + i, i}));
          const entry = {key: "decision:d", id: "d", sessionId: "s", after: 30,
            approval: phase === "pending" ? approval : undefined,
            record: phase === "answered" ? record : undefined};
          const entries = phase === "none" ? [] : [entry];
          const rows = phase === "none" ? messages : [...messages.slice(0, 30), {key: entry.key, decision: entry}, ...messages.slice(30)];
          const follow = useTranscriptFollow(scroll, stick, "chat", rows.length);
          const virtual = useVirtualizer({
            count: rows.length,
            getScrollElement: () => scroll.current,
            estimateSize: () => 180,
            getItemKey: (i) => rows[i].key,
            overscan: 3,
            anchorTo: "end",
            followOnAppend: "auto",
          });
          return (
            <div className="work-transcript" ref={scroll} onScroll={follow.onScroll} style={{height: 600, overflowY: "auto"}}>
              <div className="virtual-messages" style={{height: virtual.getTotalSize()}}>
                {virtual.getVirtualItems().map(item => {
                  const row = rows[item.index];
                  return (
                    <div key={item.key} ref={virtual.measureElement} data-index={item.index} className="virtual-message" style={{transform: "translateY(" + item.start + "px)"}}>
                      {row.decision
                        ? <DecisionRenderer value={() => <article className="approval-card" style={{height: 220}}>Run build</article>}><DecisionSlot entry={row.decision} release={count} /></DecisionRenderer>
                        : <p data-i={row.i} style={{height: 60, margin: 0}}>Message {row.i}</p>}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        }
        createRoot(document.getElementById("root")).render(<Harness />);
      `,
    },
    plugins: [
      {
        name: "follow-fixtures",
        setup(builder) {
          builder.onLoad({ filter: /\/capture-records\.ts$/ }, () => ({
            contents: "export const captureSourceTarget = () => undefined;",
          }));
          builder.onLoad({ filter: /\/lib\/bots\.ts$/ }, () => ({
            contents:
              "export const taskSessions = () => [], useWorkspaceSelect = (select) => select({ sessions: [], projects: [], bots: [] });",
          }));
        },
      },
    ],
    alias: { "@": src },
    write: false,
    bundle: true,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  }).then((result) => result.outputFiles[0].text);
  return harness;
}

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80))),
      ),
  );

async function open(t: TestContext) {
  const browser = await chromium.launch({ args: ["--disable-background-networking"] });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 900, height: 700 },
    reducedMotion: "reduce",
  });
  await page.setContent(
    '<!doctype html><html><body style="margin:0"><div id="root"></div></body></html>',
  );
  await page.addStyleTag({ content: "* { box-sizing: border-box; }" });
  await page.addStyleTag({ content: component("virtual-messages.css") });
  await page.addScriptTag({ content: await bundle() });
  await page.locator(".work-transcript p").first().waitFor();
  await settle(page);
  return page;
}

const step = async (page: Page, name: string, value: unknown) => {
  await page.evaluate(
    ([fn, arg]) => (window as unknown as Record<string, (v: unknown) => void>)[fn as string]?.(arg),
    [name, value],
  );
  await settle(page);
};

const positions = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".work-transcript") as HTMLElement;
    const top = (i: number) =>
      document.querySelector(`[data-i="${i}"]`)?.getBoundingClientRect().top;
    return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, m29: top(29), m26: top(26) };
  });

test("a new card follows at the bottom and answering it keeps the scroll and messages still", async (t) => {
  const page = await open(t);
  await step(page, "phase", "pending");
  const pending = await page.evaluate(() => {
    const el = document.querySelector(".work-transcript") as HTMLElement;
    return {
      gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      card: !!document.querySelector(".approval-card"),
    };
  });
  assert.deepEqual(pending, { gap: 0, card: true });
  const before = await positions(page);
  await step(page, "phase", "answered");
  assert.equal(await page.locator(".approval-card").count(), 0);
  assert.equal(
    await page.locator(".decision-receipt button").textContent(),
    "✓ 실행됨 · 이번만 허용 — Run build",
  );
  assert.deepEqual(await positions(page), before);
  const slot = page.locator(".decision-slot");
  assert.ok(await slot.evaluate((el) => Number.parseFloat(el.style.minHeight) > 200));
  await step(page, "more", 40);
  assert.equal(
    await slot.evaluate((el) => el.style.minHeight),
    "",
    "a new message releases the space",
  );
});

test("a reader scrolled up keeps the same lines in place when a card is answered", async (t) => {
  const page = await open(t);
  await step(page, "phase", "pending");
  await page.locator(".work-transcript").evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight - 150;
    el.dispatchEvent(new Event("scroll"));
  });
  await settle(page);
  const before = await positions(page);
  await step(page, "phase", "answered");
  assert.deepEqual(await positions(page), before);
});
