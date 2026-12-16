import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { openConversation, seedConversation } from "./addon-helpers.mjs";
import {
  browserApp,
  browserCalls,
  layout,
  openBrowser,
  plain,
  shownTab,
} from "./browser-helpers.mjs";

const page = "https://shop.example.invalid/catalog";
const block = (request) =>
  `I can do this on the site.\n\n\`\`\`t2e-browser-request\n${JSON.stringify(request)}\n\`\`\``;
const composer = (view) =>
  view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)'),
    "project composer",
  );

async function conversationCard(t, request, commands = {}) {
  const { app } = await browserApp(t, null, commands);
  const seeded = await seedConversation(app, {
    title: "Shop step",
    text: "Find a blue mug on the shop",
    answer: block(request),
    org: "company-b",
    path: join(app.root, "projects", "shop-step"),
  });
  const view = await app.restart();
  layout(view);
  await openConversation(view, "Shop step");
  const card = await view.find(
    () => view.doc.querySelector('section[aria-label="제안한 브라우저 작업"]'),
    "browser step card",
  );
  return { app, view, card, thread: seeded.id };
}
const inside = (view, card, name) =>
  view.find(
    () =>
      [...card.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === name && !b.disabled,
      ),
    name,
  );

test("F07-02 a t2e-browser-request block shows the proposed address and step, and review opens that address in the conversation organization's browser tab", async (t) => {
  const { app, view, card } = await conversationCard(t, {
    action: "search",
    url: page,
    text: "blue mug",
  });
  assert.ok(card.textContent.includes(`검색창 입력 · ${page}`));
  assert.ok(card.textContent.includes("검색어 · blue mug"));
  assert.equal(
    [...card.querySelectorAll("button")].some((b) => b.textContent.includes("숨긴 탭에서 실행")),
    false,
    "nothing can run before the user opens the tab",
  );
  (await inside(view, card, "제안한 브라우저 작업 검토")).click();
  await openBrowser(view, "Company B");
  const tab = await shownTab(app, view, "company-b", page);
  assert.ok(tab);
  assert.equal(
    browserCalls(app).some((r) => r.org && r.org !== "company-b"),
    false,
    "no other organization's tab is touched",
  );
});

test("F07-02 after review the step runs on that tab only when the user presses run, and the chosen result goes into the conversation draft", async (t) => {
  const pages = [];
  const { app, view, card } = await conversationCard(
    t,
    { action: "search", url: page, text: "blue mug" },
    {
      browser_page: (args) => {
        pages.push(plain(args));
        return args.action.kind === "inspect"
          ? { title: "Catalog", heading: "Mugs", started: 7, links: [], buttons: [], search: true }
          : {};
      },
    },
  );
  (await inside(view, card, "제안한 브라우저 작업 검토")).click();
  const tab = await shownTab(app, view, "company-b", page);
  assert.deepEqual(pages, []);
  (await inside(view, card, "검토한 단계를 숨긴 탭에서 실행")).click();
  const result = await view.find(() => card.querySelector("output"), "step result");
  assert.equal(result.textContent, "https://shop.example.invalid · 검색창을 채웠어요");
  assert.deepEqual(pages, [
    { org: "company-b", tab, url: page, action: { kind: "inspect" } },
    { org: "company-b", tab, url: page, action: { kind: "search", text: "blue mug", started: 7 } },
  ]);
  (await inside(view, card, "브라우저 결과를 초안에 넣기")).click();
  const box = await composer(view);
  await view.find(() => box.value === result.textContent, "result in the draft");
});

test("F07-02 a step the open page does not offer is refused in plain words and nothing else runs", async (t) => {
  const pages = [];
  const { app, view, card } = await conversationCard(
    t,
    { action: "button", url: page, label: "다음" },
    {
      browser_page: (args) => {
        pages.push(plain(args));
        return { title: "Catalog", heading: "", started: 3, links: [], buttons: [], search: false };
      },
    },
  );
  assert.ok(card.textContent.includes(`페이지 버튼 검토 · ${page}`));
  (await inside(view, card, "제안한 브라우저 작업 검토")).click();
  await shownTab(app, view, "company-b", page);
  (await inside(view, card, "검토한 단계를 숨긴 탭에서 실행")).click();
  const alert = await view.find(() => card.querySelector('[role="alert"]'), "refusal");
  assert.equal(alert.textContent, "현재 페이지에서 이 동작을 확인할 수 없어요.");
  assert.deepEqual(
    pages.map((p) => p.action.kind),
    ["inspect"],
  );
});

test("F07-02 the conversation's paired Chrome group opens the proposed page and its shared result goes into the draft", async (t) => {
  const opened = [];
  const receipts = [];
  const { view, card, thread } = await conversationCard(
    t,
    { action: "inspect", url: page },
    {
      chrome_open_url: (args) => {
        opened.push(plain(args));
        return null;
      },
      chrome_review_receipts: (args) => {
        receipts.push(plain(args));
        return [
          { origin: "https://other.example.invalid", step: "inspect", state: "done", at: 1 },
          { origin: "https://shop.example.invalid", step: "inspect", state: "reviewed", at: 2 },
        ];
      },
    },
  );
  (await inside(view, card, "대화 Chrome 그룹에서 검토")).click();
  await view.find(() => opened.length === 1, "Chrome tab opened");
  assert.deepEqual(opened, [
    { organizationId: "company-b", profileId: null, threadId: thread, url: page },
  ]);
  (await inside(view, card, "Chrome 작업 결과 확인")).click();
  await view.find(() => card.textContent.includes("대화에서 공유한 최근 결과"), "shared result");
  assert.deepEqual(receipts, [{ organizationId: "company-b", threadId: thread }]);
  assert.ok(card.textContent.includes("https://shop.example.invalid · inspect · reviewed"));
  (await inside(view, card, "결과를 초안에 넣기")).click();
  const box = await composer(view);
  await view.find(
    () => box.value === "https://shop.example.invalid · inspect · reviewed",
    "shared result in the draft",
  );
});

for (const action of ["chooseFile", "publish"]) {
  test(`F07-02 ${action} directs users to connected Chrome without running an in-app step`, async (t) => {
    const { app, card } = await conversationCard(t, { action, url: page });
    assert.match(card.textContent, /연결된 Chrome/);
    assert.doesNotMatch(card.textContent, /제안한 브라우저 작업 검토|숨긴 탭에서 실행/);
    assert.equal(
      app.backend.calls.some((call) => call.command === "browser_page"),
      false,
    );
  });
}
