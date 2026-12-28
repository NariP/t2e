import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { type Page, chromium } from "playwright-core";
import { buildUi as build, renderComponent } from "../../tests/support/ui.mjs";
import {
  type DecisionEntry,
  decisionEntries,
  outcomeText,
  placeDecisions,
} from "../src/lib/decision-timeline.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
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

test("an answered card says what happened", () => {
  const cases: [Partial<DecisionRecord>, string][] = [
    [{}, "✓ 실행됨 · 이번만 허용"],
    [{ answer: "approve_run" }, "✓ 실행됨 · 이 작업 동안 허용"],
    [{ plan: true, prompt: "Publish plan\nsteps" }, "✓ 계획 승인"],
    [{ state: "denied", answer: "deny" }, "✕ 거절됨"],
    [{ state: "denied", answer: "expired" }, "만료됨"],
    [{ kind: "loginCode", state: "expired", answer: "", prompt: "Code" }, "만료됨"],
    [{ kind: "question", prompt: "Which tone?", answer: "Friendly" }, "답변: Friendly"],
    [
      { kind: "question", prompt: "Pick", answer: '{"Tone?":"Calm","Size?":"Short"}' },
      "답변: Calm, Short",
    ],
    [{ kind: "question", prompt: "Pick", answer: "deny" }, "✕ 거절됨"],
    [{ kind: "loginCode", state: "filled", answer: "", prompt: "Sign in" }, "✓ 입력됨"],
    [{ kind: "gitConnection", prompt: "Connect GitHub", answer: "" }, "✓ GitHub 연결됨"],
  ];
  for (const [over, text] of cases) assert.equal(outcomeText(record(over), textFor("ko")), text);
  assert.equal(
    outcomeText(record({ kind: "question", answer: "x".repeat(200) }), textFor("ko")).length,
    "답변: ".length + 80,
  );
});

test("the last closed private input card of a conversation is a card that opens again", () => {
  const closed = { kind: "loginCode", state: "cancelled", answer: "", prompt: "Site · Password" };
  const code = {
    address: "https://fixture.test",
    kind: "secret",
    expiresAt: 0,
    closed: true,
    fields: [{ name: "Password", label: "Password" }],
  };
  const entries = decisionEntries(
    [
      record({ ...closed, id: "login-code:earlier", code: null }),
      record({ ...closed, id: "login-code:last", thread: "child", code }),
      record({ id: "other", code }),
    ],
    [],
  );
  assert.deepEqual(
    entries.map((e) => [e.id, e.sessionId, e.approval?.title, e.approval?.code?.closed]),
    [
      ["login-code:earlier", "s", undefined, undefined],
      ["login-code:last", "child", "Site · Password", true],
      ["other", "s", undefined, undefined],
    ],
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

test("an answered card keeps what it showed, read-only, with the outcome in place of the buttons", async (t) => {
  const answered = record({
    answer: "approve_run",
    presentation: {
      title: "Run build",
      reason: "Builds the app",
      targets: [{ label: "Folder", value: "sample-app" }],
      blocks: [{ kind: "command", label: "Command", body: "cargo build" }],
    },
  } as Partial<DecisionRecord>);
  const view = await renderComponent(t, {
    setup: `
      import { DecisionRenderer, DecisionSlot } from "./components/inline-decisions";
      const entry = { key: "decision:d", id: "d", sessionId: "s", after: 1, record: ${JSON.stringify(
        answered,
      )} };
      const plain = { key: "decision:q", id: "q", sessionId: "s", after: 1, record: ${JSON.stringify(
        record({ id: "q" }),
      )} };
      const pending = { key: "decision:p", id: "p", sessionId: "child", after: 1, approval: ${JSON.stringify(
        approval("p"),
      )} };
    `,
    component: `<>
      <DecisionSlot entry={entry} />
      <DecisionSlot entry={plain} />
      <DecisionRenderer value={(a, session) => <article className="approval-card">{a.title} @ {session}</article>}>
        <DecisionSlot entry={pending} from="Project · Task" />
      </DecisionRenderer>
    </>`,
  });
  const card = view.doc.querySelector(`[data-decision="d"] .decision-receipt`);
  assert.match(
    card?.textContent ?? "",
    /Run build[\s\S]*Builds the app[\s\S]*sample-app[\s\S]*cargo build/u,
  );
  assert.equal(
    card?.querySelector(".decision-outcome")?.textContent,
    "✓ 실행됨 · 이 작업 동안 허용",
  );
  assert.equal(card?.querySelectorAll("input,textarea").length, 0);
  const old = view.doc.querySelector(`[data-decision="q"] .decision-receipt`);
  assert.match(old?.textContent ?? "", /Run build[\s\S]*cargo build[\s\S]*이번만 허용/u);
  assert.equal(view.doc.querySelector(".approval-card")?.textContent, "Run build @ child");
  assert.equal(view.doc.querySelector(`[data-decision="p"] p`)?.textContent, "Project · Task");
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
                        ? <DecisionRenderer value={() => <article className="approval-card" style={{height: 220}}>Run build</article>}><DecisionSlot entry={row.decision} /></DecisionRenderer>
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
      new Promise<void>((done, fail) => {
        const el = document.querySelector(".work-transcript") as HTMLElement;
        const layout = () =>
          JSON.stringify([
            el.scrollTop,
            el.scrollHeight,
            Array.from(el.querySelectorAll(".virtual-message"), (row) => {
              const { top, height } = row.getBoundingClientRect();
              return [row.getAttribute("data-index"), top, height];
            }),
          ]);
        let last = layout();
        let still = 0;
        let frames = 0;
        const frame = () => {
          const next = layout();
          still = next === last ? still + 1 : 0;
          last = next;
          frames++;
          if (still >= 7) done();
          else if (frames > 600) fail(new Error("The transcript layout kept changing"));
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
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
  assert.match(
    (await page.locator(".decision-receipt").textContent()) ?? "",
    /Run build/u,
    "the card stays with its content",
  );
  assert.equal(
    await page.evaluate(() => {
      const el = document.querySelector(".work-transcript") as HTMLElement;
      return el.scrollHeight - el.clientHeight - el.scrollTop;
    }),
    0,
    "still at the bottom",
  );
  assert.equal(await page.locator(".decision-slot").evaluate((el) => el.style.minHeight), "");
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
  const { scrollHeight: _, ...kept } = before;
  const { scrollHeight: __, ...after } = await positions(page);
  assert.deepEqual(after, kept);
});

test("the waiting line breathes, and holds still for readers who reduce motion", async (t) => {
  const page = await open(t);
  await page.addStyleTag({ content: component("chat-progress.css") });
  const motion = () =>
    page.evaluate(() => {
      const line = document.createElement("output");
      line.className = "chat-progress";
      document.body.replaceChildren(line);
      return getComputedStyle(line).animationName;
    });
  assert.equal(await motion(), "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.equal(await motion(), "t2e-breathe");
});

const receipt = (over: object) =>
  ({ id: "d", kind: "command", state: "answered", prompt: "Run it", answer: "", ...over }) as never;

test("decision receipts", () => {
  const run = (t: Text) => [
    outcomeText(receipt({ state: "expired" }), t),
    outcomeText(receipt({ answer: "deny" }), t),
    outcomeText(receipt({ kind: "question", answer: '{"a":"Blue"}' }), t),
    outcomeText(receipt({ kind: "loginCode", state: "filled" }), t),
    outcomeText(receipt({ kind: "loginCode", state: "changed" }), t),
    outcomeText(receipt({ plan: {} }), t),
    outcomeText(receipt({ answer: "approve_run" }), t),
    outcomeText(receipt({ answer: "approve" }), t),
  ];
  assert.deepEqual(run(textFor("ko")), [
    "만료됨",
    "✕ 거절됨",
    "답변: Blue",
    "✓ 입력됨",
    "입력칸이 바뀜",
    "✓ 계획 승인",
    "✓ 실행됨 · 이 작업 동안 허용",
    "✓ 실행됨 · 이번만 허용",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Expired",
    "✕ Denied",
    "Answer: Blue",
    "✓ Entered",
    "Input field changed",
    "✓ Plan approved",
    "✓ Ran · allowed for this task",
    "✓ Ran · allowed this once",
  ]);
});

for (const lang of ["en", "ko"] as const) {
  test(`an accepted Git connection shows the result in ${lang}`, () => {
    const t = textFor(lang);
    assert.equal(
      outcomeText(record({ kind: "gitConnection", state: "accepted", answer: "" }), t),
      t("✓ GitHub connected", "✓ GitHub 연결됨"),
    );
  });
}
