import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { PROVIDERS } from "../../desktop-ui/src/lib/providers.ts";

export function compareScreens(before, after) {
  const changes = [];
  for (const screen of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[screen];
    const b = after[screen];
    if (!a || !b) {
      changes.push({ screen, field: "screen" });
      continue;
    }
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
      const x = a[index];
      const y = b[index];
      if (!x || !y || x.tag !== y.tag) {
        changes.push({ screen, index, field: "element", before: x?.tag, after: y?.tag });
        continue;
      }
      for (const field of new Set([...Object.keys(x), ...Object.keys(y)]))
        if (x[field] !== y[field])
          changes.push({ screen, index, tag: x.tag, field, before: x[field], after: y[field] });
    }
  }
  return changes;
}

const org = "personal";
const stamp = "2026-01-02T03:00:00Z";
const projects = [
  { id: "demo", name: "테스트 작업", path: "/fixture/demo", org },
  { id: "home", name: "오늘", assistant: true, path: "", org: "all" },
];
const sessions = ["first", "second", "chat", "today"].map((id, i) => ({
  id,
  projectId: i === 3 ? "home" : "demo",
  title: `작업 ${i + 1}`,
  provider: PROVIDERS[0],
  status: "idle",
  updatedAt: stamp,
  approvals:
    id === "first"
      ? [
          {
            id: "git",
            kind: "gitConnection",
            title: "GitHub 연결",
            org,
            repository:
              "/fixture/demo/a-very-long-repository-folder-name-that-keeps-going-without-any-space-to-break-the-line/nested",
          },
          {
            id: "command",
            kind: "approval",
            title: "터미널 명령 실행",
            presentation: {
              title: "터미널 명령 실행",
              reason: "실행 전에 승인을 받도록 설정돼 있어요.",
              targets: [{ label: "작업 폴더", value: "/fixture/demo" }],
              blocks: [{ kind: "command", label: "실행할 명령", body: "git status --short" }],
              expanded: false,
              unverified: false,
            },
          },
        ]
      : [],
  activities: [],
  settingsHistory: [],
  archived: false,
  reviewOnly: false,
  context: "",
  messages: [
    { id: id === "first" ? "1" : `${id}q`, role: "user", text: "목록 확인" },
    { id: id === "first" ? "2" : `${id}a`, role: "assistant", text: "확인한 **항목**입니다." },
  ],
  ...(id === "first"
    ? {
        decisions: [
          {
            id: "read",
            thread: id,
            kind: "approval",
            state: "answered",
            answer: "approve_run",
            prompt: "파일 읽기\n작업 폴더의 목록을 읽어요.",
            plan: false,
            after: 2,
          },
          {
            id: "tone",
            thread: id,
            kind: "question",
            state: "answered",
            answer: "짧게",
            prompt: "답을 어떤 길이로 쓸까요?",
            plan: false,
            after: 2,
          },
          ...["git", "command"].map((decision) => ({
            id: decision,
            thread: id,
            kind: decision === "git" ? "gitConnection" : "approval",
            state: "pending",
            answer: "",
            prompt: "",
            plan: false,
            after: 2,
          })),
        ],
      }
    : {}),
  ...(i === 2 ? { kind: "bot-chat", botId: "helper" } : {}),
}));
const bots = [
  {
    id: "helper",
    key: "helper",
    name: "테스트 도우미",
    org,
    status: "active",
    responsibility: "문서 정리",
    reason: "",
    memory: "",
    skills: [],
    revision: 1,
    provider: PROVIDERS[0],
    projectId: "demo",
    scope: { kind: "all" },
    sessionIds: [],
    taskInfo: {},
    chatSessionId: "chat",
    chatHistory: [],
    dailyReport: { enabled: false, time: "09:00" },
  },
];
const workspace = { projects, sessions, bots };
const inbox = {
  sources: [],
  items: [
    {
      id: "notice",
      org,
      service: "mail",
      title: "테스트 알림",
      body: "문서 확인",
      url: "",
      timestamp: stamp,
      important: true,
      read: false,
      archived: false,
      reason: "",
      sourceId: "item",
    },
    {
      id: "notice-slack",
      org,
      service: "slack",
      title: "채널 메시지",
      body: "배포 전에 변경 사항을 한 번 더 확인해 주실 수 있을까요? 오늘 오후 회의 전까지 정리된 목록이 필요합니다. 확인 후 스레드에 남겨 주세요.",
      url: "https://fixture.invalid/slack",
      timestamp: "2026-01-02T03:40:00Z",
      important: true,
      read: false,
      archived: false,
      reason: "",
      sourceId: "slack",
      context: {
        sender: "테스트 동료",
        location: "#general",
        kind: "channel",
        mentionedYou: true,
      },
      classification: { label: "reply_important", confidence: 0.9, needsReply: true, score: 82 },
    },
    {
      id: "notice-summary",
      org,
      service: "gmail",
      title: "주간 보고서 검토 요청",
      body: "첨부한 주간 보고서를 검토해 주세요.",
      url: "https://fixture.invalid/mail",
      timestamp: "2026-01-02T02:10:00Z",
      important: true,
      read: false,
      archived: false,
      reason: "",
      sourceId: "mail",
      context: { sender: "보고 담당", location: "", kind: "mail", mentionedYou: null },
      classification: { label: "important", confidence: 0.9 },
      summary: {
        status: "ready",
        request: "주간 보고서 검토",
        action: "금요일까지 보고서 수치 확인 후 회신",
        evidence: "첨부한 주간 보고서를 검토해 주세요.",
        model: "fixture",
        updatedAt: "2026-01-02T02:11:00Z",
      },
    },
  ],
};
const rpc = {
  organizations: [{ id: org, name: "테스트" }],
  inbox_state: inbox,
  workspace_sync: {
    ...workspace,
    revision: 1,
    epoch: "test",
    reset: true,
    order: { projects: projects.map((p) => p.id), sessions: sessions.map((s) => s.id) },
    details: sessions.map((s) => ({
      id: s.id,
      reset: true,
      metadata: s,
      messageCount: s.messages.length,
      messages: s.messages.map((message, index) => ({ message, index })),
    })),
  },
};
const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
const origin = "http://127.0.0.1";
async function serve(route, root, errors) {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin !== origin) {
    errors.push(url.origin);
    return route.abort();
  }
  const path = url.pathname;
  if (path === "/api/command")
    return route.fulfill({ json: { organizations: [org], writable: true, name: "테스트" } });
  if (path === "/api/rpc")
    return route.fulfill({ json: { result: rpc[req.postDataJSON().command] ?? [] } });
  if (path === "/api/usage")
    return route.fulfill({
      json: {
        rows: [],
        warnings: [],
        filesScanned: 0,
        collectedAt: stamp,
        startDate: stamp,
        today: stamp,
      },
    });
  const file = resolve(root, `.${path}${path.endsWith("/") ? "index.html" : ""}`);
  assert.ok(file.startsWith(root + sep));
  try {
    return await route.fulfill({ body: await readFile(file), contentType: types[extname(file)] });
  } catch {
    errors.push(path);
    return route.fulfill({ status: 404, body: "" });
  }
}
async function snapshot(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rows = [];
    for (const el of document.querySelectorAll("body *")) {
      const rect = el.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        rect.bottom <= 0 ||
        rect.top >= innerHeight ||
        rect.right <= 0 ||
        rect.left >= innerWidth ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      const style = getComputedStyle(el);
      const row = {
        tag: `${el.localName}.${[...el.classList].join(".")}`,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
      for (const k of "display position fontFamily fontSize fontWeight lineHeight letterSpacing textAlign color backgroundColor backgroundImage opacity fill stroke strokeWidth padding gap borderTop borderRight borderLeft borderBottom borderRadius boxShadow textShadow outline transform".split(
        " ",
      ))
        row[k] = style[k];
      const computed = el.computedStyleMap();
      for (const side of ["top", "right", "bottom", "left"]) {
        const property = `margin-${side}`;
        row[property] = computed.get(property).toString();
      }
      rows.push(row);
    }
    return rows;
  });
}
async function run(browser, root, width, theme, screens) {
  const phone = width === 390;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 940 },
    colorScheme: theme,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    timezoneId: "Asia/Seoul",
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) => serve(r, root, errors));
  await page.clock.setFixedTime(new Date("2026-01-02T04:00:00Z"));
  await page.addInitScript(
    ({ theme, workspace, inbox }) => {
      if (location.protocol !== "http:") return;
      window.t2ePreview = { workspace, inbox };
      localStorage.setItem("my-agent.theme", theme);
      localStorage.setItem("t2e.remote.theme", theme);
      const panes = workspace.sessions
        .slice(0, location.search.includes("split") ? 2 : 1)
        .map((s) => ({
          id: s.id,
          title: s.title,
          sessionId: s.id,
          projectId: s.projectId,
          provider: s.provider,
          weight: 1,
        }));
      localStorage.setItem(
        "t2e.project-desk.v6:all",
        JSON.stringify({ tabs: [{ id: "tab", panes, focused: "first" }], active: "tab" }),
      );
    },
    { theme, workspace, inbox },
  );
  async function record(name) {
    const key = [width, theme, name].join("-");
    const rows = await snapshot(page);
    assert.ok(rows.length > 8, key);
    assert.equal(
      await page.locator("html").evaluate((el) => el.classList.contains("dark")),
      theme === "dark",
    );
    screens[key] = rows;
    if (process.env.T2E_SCREENS)
      await page.screenshot({ path: join(process.env.T2E_SCREENS, `${key}.png`) });
    console.log(key, rows.length);
  }
  try {
    for (const name of phone
      ? ["phone"]
      : [
          "today",
          "bots",
          "projects",
          "split",
          "inbox",
          "connections",
          "vault",
          "deployments",
          "studio",
        ]) {
      let path = `/#${name}`;
      if (name === "split") path = "/?split#projects";
      if (phone) path = "/remote/?project=demo&session=first";
      await page.goto("about:blank");
      await page.goto(origin + path);
      await page.addStyleTag({
        content:
          "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}",
      });
      const main = { today: "home", studio: "home", split: "projects" }[name] ?? name;
      await page.locator(phone ? ".remote-app" : `main.page-${main}`).waitFor();
      if (name === "bots") {
        await page.locator(".bot-navigator .bot-roster-row").first().click();
        await page.locator(".bot-chat-pane textarea").waitFor();
      }
      if (name === "projects" || name === "split")
        await page
          .locator(".desk-pane textarea")
          .nth(name === "split" ? 1 : 0)
          .waitFor();
      if (phone) await page.locator(".remote-app textarea").first().waitFor();
      if (name === "today") await page.getByRole("textbox", { name: "T2E에게 요청" }).waitFor();
      if (name === "studio") {
        await page.getByRole("tab", { name: "생성 현황", selected: true }).waitFor();
        await page
          .locator(".workbench-panel .generation-panel")
          .getByRole("button", { name: "이 대화" })
          .waitFor();
      }
      if (name === "vault") await page.locator(".vault-panel").waitFor();
      if (name === "deployments") await page.locator(".deployment-dashboard").waitFor();
      if (name === "connections") await page.locator(".settings-panel").waitFor();
      if (name === "inbox") await page.getByText("테스트 알림", { exact: true }).first().waitFor();
      await page.waitForFunction(() => !document.body.innerText.includes("불러오는 중…"));
      await record(name);
      if (name === "today") {
        const menu = page.getByRole("button", { name: "화면 도구 더 보기" });
        await menu.hover();
        await record("hover");
        await page.mouse.move(0, 0);
        await page.getByRole("textbox", { name: "T2E에게 요청" }).focus();
        await record("focus");
        await menu.click();
        await page.getByRole("menuitem", { name: "실행 현황" }).waitFor();
        await record("menu");
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "알림 열기" }).click();
        await page
          .locator('.composer-drawer[aria-label="알림"] .notice-chat-card')
          .first()
          .waitFor();
        await record("notices");
      }
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error(page.url(), errors, (await page.locator("body").innerText()).slice(-450));
    throw e;
  } finally {
    await page.close();
  }
}
async function main() {
  const [output, reference, root = "dist"] = process.argv.slice(2);
  assert.ok(output);
  const screens = {};
  const browser = await chromium.launch({
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  try {
    for (const width of [1440, 900, 390])
      for (const theme of ["light", "dark"])
        await run(browser, resolve(root), width, theme, screens);
  } finally {
    await browser.close();
  }
  await writeFile(output, JSON.stringify(screens));
  if (reference) {
    const changes = compareScreens(JSON.parse(await readFile(reference, "utf8")), screens);
    console.log(changes.length, "changes", changes.slice(0, 5));
    process.exitCode = changes.length ? 1 : 0;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
