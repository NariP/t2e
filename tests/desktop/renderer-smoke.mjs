import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright-core";

const output = resolve(process.argv[2] || "dist");
const origin = "http://127.0.0.1";
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};
const errors = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1380, height: 920 },
    serviceWorkers: "block",
  });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push(`unexpected external request: ${url.href}`);
      await route.abort();
      return;
    }
    if (url.pathname === "/api/usage") {
      await route.fulfill({
        json: {
          rows: [],
          collectedAt: "2026-01-01",
          startDate: "2026-01-01",
          today: "2026-01-01",
          warnings: [],
          filesScanned: 0,
          claudeFound: false,
          codexFound: false,
          pricingDate: "",
        },
      });
      return;
    }
    const path = resolve(output, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
    assert.ok(path.startsWith(output + sep));
    try {
      await route.fulfill({ body: await readFile(path), contentType: types[extname(path)] });
    } catch {
      await route.fulfill({ status: 404, body: "" });
    }
  });
  const workbench = page.locator("#workbench-panel");
  const browserWorkspace = workbench.locator(".browser-workspace");
  const routes = [
    "projects",
    "bots",
    "today",
    "inbox",
    "usage",
    "journal",
    "tasks",
    "deployments",
    "routines",
    "skills",
    "studio",
    "vault",
    "connectors",
    "browser",
    "connections",
  ];
  for (const route of routes) {
    if (route === "browser") {
      await page.getByRole("button", { name: "브라우저", exact: true }).click();
      await browserWorkspace.waitFor();
      assert.deepEqual(errors, [], route);
      console.log(`${route} OK`);
      continue;
    }
    await page.goto(`${origin}/#${route}`);
    await page.waitForFunction(
      (expected) =>
        location.hash === `#${expected}` &&
        document
          .querySelector(`main.page-${expected === "today" ? "home" : expected}`)
          ?.innerText.trim().length > 0 &&
        !document.querySelector("main")?.innerText.includes("불러오는 중…"),
      route === "studio" ? "today" : route,
    );
    if (route === "studio") await workbench.getByRole("tab", { name: "생성 현황" }).waitFor();
    if (route === "projects")
      await page.getByRole("textbox", { name: "프로젝트·대화 검색" }).waitFor();
    if (route === "bots") {
      const create = page.getByRole("button", { name: "봇 만들기", exact: true });
      await create.click();
      const input = page.getByRole("textbox", { name: "T2E에게 요청" });
      await page.waitForURL("**/#today");
      const prefix = "봇 만들어 줘: ";
      assert.equal(await input.inputValue(), prefix);
      assert.ok(
        await input.evaluate(
          (el) => document.activeElement === el && el.selectionStart === el.value.length,
        ),
      );
      await input.fill("리포트 확인");
      const bots = page.getByRole("button", { name: "봇", exact: true });
      await bots.click();
      await create.click();
      assert.equal(await input.inputValue(), `리포트 확인\n\n${prefix}`);
      await bots.click();
      await create.click();
      assert.equal(await input.inputValue(), `리포트 확인\n\n${prefix}`);
    }
    assert.ok(await page.getByRole("button", { name: "T2E 홈" }).count(), route);
    const hiddenIcons = await page.evaluate(() =>
      [...document.querySelectorAll(".sidebar .nav-item")]
        .filter((item) => item.getBoundingClientRect().width > 0)
        .filter((item) => {
          const icon = item.querySelector("svg.sidebar-icon-front, :scope > svg");
          if (!icon?.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
            return true;
          const box = icon.getBoundingClientRect();
          return box.width === 0 || box.height === 0;
        })
        .map((item) => item.getAttribute("aria-label") || item.textContent.trim()),
    );
    assert.deepEqual(hiddenIcons, [], `${route}: rail items without a visible icon`);
    assert.deepEqual(errors, [], route);
    console.log(`${route} OK`);
  }
  await page.goto(`${origin}/#today`);
  const input = page.getByRole("textbox", { name: "T2E에게 요청" });
  const menu = page.getByRole("listbox", { name: "명령어 선택" });
  for (const [panel, name, view] of [
    ["board", "협업 보드", "swarm"],
    ["insights", "로컬 인사이트", "insights"],
  ]) {
    await input.fill(`/${panel}`);
    await menu.getByText(`/${panel}`, { exact: true }).click();
    await workbench.locator(`.${view}-panel`).getByRole("heading", { name, exact: true }).waitFor();
    assert.deepEqual(errors, [], panel);
    console.log(`/${panel} OK`);
  }
  await page.goto(`${origin}/#browser`);
  await browserWorkspace.waitFor();
  assert.deepEqual(errors, [], "#browser");
  console.log("#browser OK");
} finally {
  await browser.close();
}
