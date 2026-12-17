import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const origin = "http://127.0.0.1";
const dist = resolve(process.env.T2E_TEST_WEB_DIST ?? "dist");
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
};
const usage = {
  rows: [],
  collectedAt: "2026-01-01",
  startDate: "2026-01-01",
  today: "2026-01-01",
  warnings: [],
  filesScanned: 0,
  claudeFound: false,
  codexFound: false,
  pricingDate: "",
};

async function serve(route, errors) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin || request.method() !== "GET") {
    errors.push(`Blocked ${request.method()} ${url.href}`);
    return route.abort();
  }
  if (url.pathname === "/api/usage") return route.fulfill({ json: usage });
  const path = resolve(dist, url.pathname === "/" ? "index.html" : `.${url.pathname}`);
  if (!path.startsWith(dist + sep)) {
    errors.push(`Invalid asset path: ${url.pathname}`);
    return route.abort();
  }
  try {
    const body = await readFile(path);
    return route.fulfill({ body, contentType: types[extname(path)] });
  } catch (error) {
    errors.push(error.message);
    return route.abort();
  }
}

async function openHome(t) {
  const errors = [];
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  t.after(async () => {
    try {
      await Promise.all(browser.contexts().map((context) => context.close()));
    } finally {
      await browser.close();
    }
    assert.deepEqual(errors, []);
  });
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1380, height: 920 },
    locale: "ko-KR",
  });
  assert.deepEqual(await context.storageState(), { cookies: [], origins: [] });
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  });
  context.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  await context.route("**/*", (route) => serve(route, errors));
  await context.routeWebSocket("**/*", (socket) => {
    errors.push(`Blocked WebSocket: ${socket.url()}`);
    return socket.close();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await checkPage(page, "today", composer(page));
  return page;
}

function composer(page) {
  return page.getByRole("textbox", { name: "T2E에게 요청", exact: true });
}

async function checkLayout(page, surface, label) {
  await surface.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const sizes = await surface.evaluate((element) =>
    [document.documentElement, element].map((node) => ({
      width: node.clientWidth,
      content: node.scrollWidth,
    })),
  );
  assert.ok((await surface.innerText()).trim(), `${label} is empty`);
  assert.equal(await page.locator(".error-screen").count(), 0, label);
  for (const { width, content } of sizes) {
    assert.ok(width > 0 && content <= width + 2, `${label}: ${content}px in ${width}px`);
  }
}

async function checkPage(page, route, ready) {
  await page.waitForURL(`${origin}/#${route}`);
  await ready.waitFor();
  const name = route === "today" ? "home" : route;
  await checkLayout(page, page.locator(`main.page-${name}`), route);
}

async function navigate(page, name, route, ready) {
  await page.locator(".sidebar").getByRole("button", { name, exact: true }).click();
  await checkPage(page, route, ready);
}

async function typeText(input, text) {
  await input.click();
  assert.ok(await input.evaluate((el) => document.activeElement === el));
  await input.pressSequentially(text);
  assert.equal(await input.inputValue(), text);
}

test("home, projects, bots, usage and settings stay usable through sidebar and keyboard navigation", async (t) => {
  const page = await openHome(t);
  const search = page.getByRole("textbox", { name: "프로젝트·대화 검색" });
  await navigate(page, "프로젝트", "projects", search);
  await typeText(search, "qa-project");
  await navigate(page, "봇", "bots", page.getByRole("button", { name: "봇 만들기", exact: true }));
  await navigate(page, "사용량", "usage", page.getByRole("heading", { name: "토큰 사용 기록" }));
  const settings = page.locator("main .settings-panel");
  await navigate(
    page,
    "연결 및 설정",
    "connections",
    settings.getByRole("heading", { name: "설정", exact: true }),
  );
  await settings.getByRole("tab", { name: "AI · 프로필" }).click();
  await settings.getByRole("tab", { name: "AI · 프로필", selected: true }).waitFor();
  await settings.getByRole("heading", { name: "상호 리뷰", exact: true }).waitFor();
  await checkLayout(page, settings, "AI profiles");
  await navigate(page, "오늘", "today", composer(page));
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "빠르게 찾기" });
  await typeText(dialog.getByRole("textbox", { name: "검색어" }), "qa");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await checkPage(page, "today", composer(page));
});

test("the header keeps run status and omits settings shortcuts", async (t) => {
  const page = await openHome(t);
  await page.getByRole("button", { name: "화면 도구 더 보기" }).click();
  const menu = page.getByRole("menu");
  const runs = menu.getByRole("menuitem", { name: "실행 현황" });
  await runs.waitFor();
  assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["실행 현황"]);
  await runs.click();
  await page.getByRole("tab", { name: "실행 현황", selected: true }).waitFor();
});

test("the collapsed rail and narrow menu open settings with a guide on every tab", async (t) => {
  const page = await openHome(t);
  const settings = page.locator("main .settings-panel");
  const title = settings.getByRole("heading", { name: "설정", exact: true });
  const guide = settings.getByRole("button", { name: "티투이 연결 가이드" });
  const sidebar = page.locator("#main-navigation");
  assert.ok(await page.locator(".sidebar-collapsed #main-navigation").isVisible());
  await navigate(page, "연결 및 설정", "connections", title);
  assert.equal(await guide.count(), 1);
  await navigate(page, "오늘", "today", composer(page));
  await page.setViewportSize({ width: 390, height: 660 });
  await sidebar.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  await navigate(page, "연결 및 설정", "connections", title);
  await sidebar.waitFor({ state: "hidden" });
  for (const name of ["원격 연결", "애드온"]) {
    await settings.getByRole("tab", { name, exact: true }).click();
    await settings.getByRole("tabpanel", { name, exact: true }).waitFor();
    await checkLayout(page, settings, name);
  }
  await guide.click();
  const dialog = page.getByRole("dialog", { name: "티투이 연결 가이드" });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await settings.getByRole("tab", { name: "애드온", selected: true }).waitFor();
});

async function checkPanel(page, name, heading) {
  const workbench = page.locator("#workbench-panel");
  await workbench.getByRole("tab", { name, exact: true, selected: true }).waitFor();
  const panel = workbench.getByRole("tabpanel", { name, exact: true });
  await panel.getByRole("heading", { name: heading, exact: true }).waitFor();
  assert.equal(await composer(page).inputValue(), "");
  await checkLayout(page, panel, name);
  await checkLayout(page, panel.locator(".tool-pane, .browser-workspace"), name);
  return panel;
}

test("slash commands open the collaboration board and local insights in switchable workbench tabs", async (t) => {
  const page = await openHome(t);
  const input = composer(page);
  const menu = page.getByRole("listbox", { name: "명령어 선택" });
  await typeText(input, "/board");
  await menu.getByRole("option").filter({ hasText: "/board" }).waitFor();
  await input.press("Enter");
  const board = await checkPanel(page, "협업 보드", "협업 보드");
  await board.getByText("활성 프로젝트 대화에서 협업 보드를 열어 주세요.").waitFor();
  await typeText(input, "/insights");
  await menu.getByRole("option").filter({ hasText: "/insights" }).click();
  const insights = await checkPanel(page, "인사이트", "로컬 인사이트");
  await insights.getByText("로컬 전용 집계", { exact: true }).waitFor();
  await insights.getByText("분석 세션", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "협업 보드", exact: true }).click();
  await checkPanel(page, "협업 보드", "협업 보드");
  await page.getByRole("button", { name: "패널 접기", exact: true }).click();
  await board.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "작업 패널 열기", exact: true }).click();
  await checkPanel(page, "협업 보드", "협업 보드");
});

test("the built-in browser keeps the loopback address when switching tabs", async (t) => {
  const page = await openHome(t);
  await page.locator(".sidebar").getByRole("button", { name: "브라우저", exact: true }).click();
  const panel = await checkPanel(page, "브라우저", /브라우저$/);
  const tabs = panel.getByRole("tablist", { name: "브라우저 탭" }).getByRole("tab");
  assert.equal(await tabs.count(), 1);
  const address = panel.getByRole("textbox", { name: "웹 주소" });
  await typeText(address, origin);
  await address.press("Enter");
  const local = panel.getByRole("tab", { name: "127.0.0.1", exact: true });
  await local.waitFor();
  await panel.getByRole("button", { name: "새 탭", exact: true }).click();
  await tabs.nth(1).waitFor();
  assert.equal(await tabs.count(), 2);
  assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
  assert.equal(await address.inputValue(), "");
  await checkLayout(page, panel, "브라우저 새 탭");
  await local.click();
  assert.equal(await address.inputValue(), `${origin}/`);
});
