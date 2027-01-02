import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openConversation, seedConversation, ui } from "./addon-helpers.mjs";
import { browserApp, browserCalls, chooseTag, go, openBrowser, plain } from "./browser-helpers.mjs";

const importCalls = (app) =>
  plain(app.backend.calls.filter((c) => c.command === "browser_chrome_import").map((c) => c.args));

test("F07-01 each organization opens its own built-in browser tabs, and back, forward and reload act on that organization's tab", async (t) => {
  const { app, view, h } = await browserApp(t, null);
  await openBrowser(view, "Personal");
  await chooseTag(view, h, "Company A");
  const a = await openBrowser(view, "Company A");
  go(view, a, "https://work.example.invalid/start");
  await view.find(
    () => browserCalls(app).some((r) => r.kind === "show" && r.org === "company-a"),
    "Company A tab shown",
  );
  const shown = browserCalls(app).findLast((r) => r.kind === "show");
  assert.equal(shown.url, "https://work.example.invalid/start");
  assert.equal(shown.hidden, false);
  const tab = shown.tab;
  for (const name of ["뒤로", "앞으로", "새로고침"]) await view.click(name);
  await view.find(() => browserCalls(app).some((r) => r.kind === "reload"), "reload sent");
  assert.deepEqual(
    browserCalls(app)
      .filter((r) => ["back", "forward", "reload"].includes(r.kind))
      .map((r) => plain(r)),
    ["back", "forward", "reload"].map((kind) => ({ kind, org: "company-a", tab })),
  );

  await chooseTag(view, h, "Company B");
  const b = await openBrowser(view, "Company B");
  assert.equal(b.querySelector('input[aria-label="웹 주소"]').value, "");
  go(view, b, "https://shop.example.invalid/");
  await view.find(
    () => browserCalls(app).some((r) => r.kind === "show" && r.org === "company-b"),
    "Company B tab shown",
  );
  const other = browserCalls(app).findLast((r) => r.kind === "show");
  assert.notEqual(other.tab, tab);
  assert.equal(other.url, "https://shop.example.invalid/");

  await chooseTag(view, h, "Company A");
  const back = await openBrowser(view, "Company A");
  await view.find(
    () =>
      back.querySelector('input[aria-label="웹 주소"]').value ===
      "https://work.example.invalid/start",
    "Company A keeps its tab",
  );
  await view.find(() => {
    const last = browserCalls(app).findLast((r) => r.kind === "show");
    return last?.org === "company-a" && last.tab === tab;
  }, "Company A tab shown again");
});

async function chromeDoubles(root, profiles) {
  await writeFile(
    join(root, "fixture-chrome-import.json"),
    JSON.stringify({
      profiles,
      chooseFolder: {
        profiles: [{ id: "Default", label: "Personal · ada@example.invalid" }],
        remembered: null,
      },
      import: { imported: 5, sites: 2, skipped: 1 },
    }),
  );
}

test("F07-05 the browser screen lists Chrome profiles, pre-selects the remembered one and imports only after the button into the chosen organization", async (t) => {
  const { app, view } = await browserApp(t);
  await chromeDoubles(app.root, {
    profiles: [
      { id: "Default", label: "Personal · ada@example.invalid" },
      { id: "Profile 1", label: "Work · ada@work.example.invalid" },
    ],
    remembered: "Profile 1",
  });
  await openBrowser(view, "Company A");
  await view.click("Chrome 프로필 연결");
  const dialog = await view.find(() => view.doc.querySelector('[role="dialog"]'), "dialog");
  await view.click("크롬 로그인 가져오기");
  const select = await view.find(
    () => dialog.querySelector('[role="combobox"][aria-label="크롬 프로필"]'),
    "profile select",
  );
  assert.equal(select.textContent.trim(), "Work · ada@work.example.invalid");
  assert.ok(dialog.textContent.includes("저장할 곳 · Company A"));
  assert.deepEqual(importCalls(app), [{ org: "company-a", action: { kind: "profiles" } }]);
  await view.click("이 조직으로 가져오기");
  await view.find(
    () =>
      dialog.textContent.includes(
        "사이트 2곳의 쿠키 5개를 가져왔어요. 만료됐거나 옮길 수 없는 1개는 뺐어요.",
      ),
    "import result",
  );
  assert.deepEqual(importCalls(app), [
    { org: "company-a", action: { kind: "profiles" } },
    { org: "company-a", action: { kind: "import", profile: "Profile 1" } },
  ]);
});

test("F07-05 an unreadable Chrome folder shows a failure with a Chrome folder button that reads the list again", async (t) => {
  const { app, view } = await browserApp(t);
  await chromeDoubles(app.root, "Chrome profiles are unavailable.");
  await openBrowser(view, "Company A");
  await view.click("Chrome 프로필 연결");
  const dialog = await view.find(() => view.doc.querySelector('[role="dialog"]'), "dialog");
  await view.click("크롬 로그인 가져오기");
  const alert = await view.find(() => dialog.querySelector('[role="alert"]'), "failure");
  assert.equal(
    alert.textContent,
    "크롬 로그인을 가져오지 못했어요. Chrome을 확인한 뒤 다시 시도해 주세요.",
  );
  await view.click("Chrome 폴더 선택");
  await view.find(
    () => dialog.querySelector('[role="combobox"][aria-label="크롬 프로필"]'),
    "profiles after choosing the folder",
  );
  assert.deepEqual(
    importCalls(app).map((c) => c.action.kind),
    ["profiles", "chooseFolder"],
  );
  assert.ok(!importCalls(app).some((c) => c.action.kind === "import"));
});

test("F07-05 a t2e-chrome-import block in a conversation shows the same picker for that conversation's organization and imports only on the button", async (t) => {
  const { app, view } = await browserApp(t, null);
  await chromeDoubles(app.root, {
    profiles: [{ id: "Default", label: "Personal · ada@example.invalid" }],
    remembered: null,
  });
  const folder = join(app.root, "projects", "chrome-card");
  await mkdir(folder, { recursive: true });
  await seedConversation(app, {
    title: "Chrome card",
    text: "Bring my Chrome logins",
    answer: "Choose the Chrome profile below.\n\n```t2e-chrome-import\n{}\n```",
    org: "company-b",
    path: folder,
  });
  const reopened = await app.restart();
  reopened.doc.documentElement.lang = "ko";
  await openConversation(reopened, "Chrome card");
  await reopened.click("크롬 로그인 가져오기");
  const select = await reopened.find(
    () => reopened.doc.querySelector('[role="combobox"][aria-label="크롬 프로필"]'),
    "card picker",
  );
  const card = select.closest("section");
  assert.ok(card.textContent.includes("저장할 곳 · Company B"));
  assert.deepEqual(importCalls(app), [{ org: "company-b", action: { kind: "profiles" } }]);
  const h = ui(reopened);
  h.key(select, "Enter");
  (
    await reopened.find(
      () => h.byText('[role="option"]', "Personal · ada@example.invalid"),
      "profile option",
    )
  ).click();
  await reopened.click("이 조직으로 가져오기");
  await reopened.find(() => card.textContent.includes("쿠키 5개를 가져왔어요"), "card result");
  assert.deepEqual(importCalls(app).at(-1), {
    org: "company-b",
    action: { kind: "import", profile: "Default" },
  });
});

test("F07-06 the browser screen pairs a Chrome profile to the chosen organization and disconnects only that pairing", async (t) => {
  const { app, view } = await browserApp(t, "company-b");
  const chrome = join(app.root, "chrome");
  await mkdir(chrome, { recursive: true });
  await writeFile(
    join(chrome, "Local State"),
    JSON.stringify({
      profile: { info_cache: { Default: { name: "Personal" }, "Profile 1": { name: "Work" } } },
    }),
  );
  await openBrowser(view, "Company B");
  await view.click("Chrome 프로필 연결");
  const dialog = await view.find(() => view.doc.querySelector('[role="dialog"]'), "dialog");
  const inside = (name) =>
    view.find(
      () =>
        [...dialog.querySelectorAll("button")].find(
          (b) => b.textContent.trim() === name && !b.disabled,
        ),
      name,
    );
  (await inside("Chrome 프로필 연결")).click();
  (
    await view.find(
      () =>
        [...dialog.querySelectorAll("li")]
          .find((row) => row.textContent.startsWith("Work"))
          ?.querySelector("button:not(:disabled)"),
      "Work row",
    )
  ).click();
  const code = await view.find(
    () =>
      [...dialog.querySelectorAll("output")]
        .map((node) => node.textContent.trim())
        .find((text) => /^[A-Za-z0-9_-]{8,}$/.test(text)),
    "pairing code",
  );
  assert.deepEqual(
    plain(app.backend.calls.filter((c) => c.command === "chrome_pair_start").map((c) => c.args)),
    [{ organizationId: "company-b", profileId: "Profile 1" }],
  );
  assert.equal((await app.backend.invoke("fixture_extension_pair", { code })).ok, true);
  const status = (org) =>
    app.backend.invoke("chrome_pair_status", { organizationId: org, profileId: "Profile 1" });
  await view.find(async () => (await status("company-b")) === "paired", "extension paired");
  const connected = () => dialog.querySelector('li [data-state="paired"]');
  await view.find(() => connected()?.textContent.includes("Work"), "the app notices the pairing");
  (await inside("연결 해제")).click();
  await view.find(() => !connected(), "unpaired");
  assert.deepEqual(
    plain(app.backend.calls.filter((c) => c.command === "chrome_pair_revoke").map((c) => c.args)),
    [{ organizationId: "company-b", profileId: "Profile 1" }],
  );
  assert.equal(await status("company-b"), "disconnected");
  const saved = (await app.backend.invoke("read_profile_section", { section: "onboarding" }))
    .chrome;
  assert.deepEqual(saved["company-b"] ?? [], []);
});
