import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { type Page, chromium } from "playwright-core";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const component = (file: string) => readFileSync(resolve(src, "components", file), "utf8");
const transcriptOf = (code: string, open: RegExp, close: RegExp) => {
  const start = code.search(open);
  assert.ok(start >= 0, `${open} not found`);
  const rest = code.slice(start);
  return rest.slice(0, rest.search(close));
};

test("pending cards live in the dock above the composer, never inside the scrolling transcript", () => {
  const project = component("project-workspace.tsx");
  const projectTranscript = transcriptOf(
    project,
    /<div className="work-transcript"/u,
    /<ChatComposer/u,
  );
  const projectScroller = projectTranscript.slice(0, projectTranscript.search(/<PendingDock/u));
  assert.doesNotMatch(projectScroller, /ApprovalCard|LoginCodeStatus|BotTaskApprovals/u);
  assert.match(
    project,
    /<PendingDock[\s\S]*?<LoginCodeStatus[\s\S]*?<BotTaskApprovals[\s\S]*?approvals\.map[\s\S]*?<ApprovalCard[\s\S]*?<\/PendingDock>\s*\{!paused && session && project && \(\s*<ConversationStrip/u,
  );
  assert.doesNotMatch(project, /className="transcript-latest"/u);

  const today = component("today-workspace.tsx");
  const todayScroller = transcriptOf(
    today,
    /<div className="today-scroll"/u,
    /today-composer-dock/u,
  );
  assert.doesNotMatch(todayScroller, /ApprovalCard|LoginCodeStatus/u);
  assert.match(
    today,
    /<div className="today-composer-dock">\s*<PendingDock[\s\S]*?<LoginCodeStatus[\s\S]*?<ApprovalCard[\s\S]*?<\/PendingDock>\s*<TodayBriefingPopover/u,
  );

  const timeline = component("virtual-messages.tsx");
  assert.doesNotMatch(timeline, /BotTaskApprovals/u);

  const remote = component("remote-app.tsx");
  const status = transcriptOf(remote, /<RemoteTranscript/u, /<\/RemoteTranscript>/u);
  assert.doesNotMatch(
    status.slice(status.search(/\n\s*>\n/u)),
    /PhoneApprovalCard|LoginCodeStatus/u,
  );
  assert.match(
    remote,
    /dock=\{[\s\S]*?<LoginCodeStatus[\s\S]*?<BotTaskApprovals[\s\S]*?PhoneApprovalCard/u,
  );
  assert.match(component("remote-transcript.tsx"), /<PendingDock[\s\S]*?LatestMessageButton/u);
});

const styles = [
  "project-workspace.css",
  "chat-composer.css",
  "composer-strip.css",
  "transcript.css",
  "latest-message-button.css",
  "pending-dock.css",
  "today-workspace.css",
  "remote.css",
];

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
        import {PendingDock} from "./components/pending-dock";
        import {LatestMessageButton} from "./components/latest-message-button";
        import {useTranscriptFollow} from "./lib/reading-positions";
        const messages = Array.from({length: 30}, (_, i) => i);
        function Harness() {
          const scroll = useRef(null);
          const stick = useRef(true);
          const [cards, setCards] = useState(0);
          const [strip, setStrip] = useState(false);
          const [tail, setTail] = useState(20);
          window.setCards = n => flushSync(() => setCards(n));
          window.setStrip = on => flushSync(() => setStrip(on));
          window.setTail = h => flushSync(() => setTail(h));
          const follow = useTranscriptFollow(scroll, stick, "chat", messages.length);
          return (
            <main className="page-projects">
              <div className="project-workspace">
                <div className="work-layout">
                  <div className="work-main">
                    <div className="work-transcript" ref={scroll} onScroll={follow.onScroll}>
                      <div>
                        {messages.map(i => <p key={i} data-i={i} style={{height: 60, margin: 0}}>Message {i}</p>)}
                      </div>
                      <div className="tail" style={{height: tail}} />
                    </div>
                    <PendingDock latest={follow.away && <LatestMessageButton onClick={follow.latest} />}>
                      {Array.from({length: cards}, (_, i) => (
                        <article key={i} className="approval-card" style={{height: 140}}>Card {i}</article>
                      ))}
                    </PendingDock>
                    {strip && <div className="composer-strip bot-tasks-bar"><button type="button" style={{height: 26}}>task</button></div>}
                    <form className="work-compose"><textarea /></form>
                  </div>
                </div>
              </div>
            </main>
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

async function open(t: TestContext) {
  const browser = await chromium.launch({
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1000, height: 800 },
    reducedMotion: "reduce",
  });
  await page.setContent(
    '<!doctype html><html><body style="margin:0"><div id="root"></div></body></html>',
  );
  await page.addStyleTag({
    content:
      ":root { --chat-width: 780px; --border: #ccc; --background: #fff; --card: #fff; } * { box-sizing: border-box; }",
  });
  for (const name of styles) await page.addStyleTag({ content: component(name) });
  await page.addScriptTag({ content: await bundle() });
  await page.locator(".work-transcript p").first().waitFor();
  await settle(page);
  return page;
}

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50))),
      ),
  );

async function transcript(page: Page) {
  return page.evaluate(() => {
    const el = document.querySelector(".work-transcript") as HTMLElement;
    const last = document.querySelector('[data-i="29"]') as HTMLElement;
    const mid = document.querySelector('[data-i="12"]') as HTMLElement;
    return {
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      last: last.getBoundingClientRect().top,
      mid: mid.getBoundingClientRect().top,
    };
  });
}

async function cards(page: Page, n: number) {
  await page.evaluate(
    (count) => (window as unknown as { setCards(n: number): void }).setCards(count),
    n,
  );
  await settle(page);
}

const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
  });

test("a pending card that comes and goes leaves the transcript where it was at the bottom", async (t) => {
  const page = await open(t);
  const before = await transcript(page);
  assert.ok(before.scrollTop > 0, "starts following at the bottom");
  assert.ok(
    Math.abs(before.scrollTop - (before.scrollHeight - before.clientHeight)) < 2,
    "starts at the bottom",
  );
  assert.equal(await page.locator(".pending-dock-cards").isVisible(), false);
  for (const n of [1, 2, 1, 3, 0]) {
    await cards(page, n);
    assert.deepEqual(await transcript(page), before, `${n} pending card(s)`);
  }
});

test("a reader scrolled up keeps the same lines in place while cards come and go", async (t) => {
  const page = await open(t);
  await page.locator(".work-transcript").evaluate((el) => {
    el.scrollTop = 300;
    el.dispatchEvent(new Event("scroll"));
  });
  await settle(page);
  const before = await transcript(page);
  assert.equal(before.scrollTop, 300);
  for (const n of [1, 3, 2, 0]) {
    await cards(page, n);
    assert.deepEqual(await transcript(page), before, `${n} pending card(s)`);
  }
  await page.evaluate(() => (window as unknown as { setTail(h: number): void }).setTail(200));
  await settle(page);
  assert.equal((await transcript(page)).scrollTop, 300, "growth below the last message");
});

test("the dock sits above the composer in its column, scrolls inside, and holds the latest button", async (t) => {
  const page = await open(t);
  await cards(page, 1);
  const compose = await box(page, ".work-compose");
  const one = await box(page, ".pending-dock-cards");
  assert.ok(one.bottom <= compose.top, "above the composer");
  assert.ok(compose.top - one.bottom <= 24, "attached to the composer");
  assert.equal(one.left, compose.left);
  assert.equal(one.right, compose.right);
  assert.equal(compose.right - compose.left, 780);
  const shown = await page.locator(".pending-dock-cards").evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      overflowY: style.overflowY,
      maxHeight: style.maxHeight,
      transition: style.transitionDuration,
      animation: style.animationName,
    };
  });
  assert.deepEqual(shown, {
    overflowY: "auto",
    maxHeight: "320px",
    transition: "0s",
    animation: "none",
  });
  await cards(page, 4);
  const many = await page.locator(".pending-dock-cards").evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    overflowing: el.scrollHeight > el.clientHeight,
    first: el.firstElementChild?.textContent,
  }));
  assert.deepEqual(many, { height: 320, overflowing: true, first: "Card 0" });
  assert.equal((await box(page, ".pending-dock-cards")).bottom, one.bottom, "grows upward");

  await page.locator(".work-transcript").evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  const latest = page.locator(".pending-dock .latest-message-button");
  await latest.waitFor();
  assert.ok(
    (await box(page, ".pending-dock .latest-message-button")).bottom <=
      (await box(page, ".pending-dock-cards")).top,
  );
  await cards(page, 0);
  const alone = await box(page, ".pending-dock .latest-message-button");
  assert.ok(alone.bottom <= compose.top && compose.top - alone.bottom <= 24);
});

test("the dock stays above the drawer button row", async (t) => {
  const page = await open(t);
  await page.evaluate(() => (window as unknown as { setStrip(on: boolean): void }).setStrip(true));
  await cards(page, 1);
  const strip = await box(page, ".bot-tasks-bar");
  const dock = await box(page, ".pending-dock-cards");
  assert.ok(dock.bottom <= strip.top, "cards do not cover the drawer buttons");
  assert.ok(strip.top - dock.bottom <= 12);
});
