import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { browserApp, browserCalls, go, openBrowser, plain, shownTab } from "./browser-helpers.mjs";

const SITE = "https://login.example.invalid";
const saved = [
  { id: randomUUID(), org: "company-a", origin: SITE, label: "Work admin" },
  { id: randomUUID(), org: "company-a", origin: SITE, label: "Work billing" },
  { id: randomUUID(), org: "company-a", origin: `${SITE}.other.invalid`, label: "Look-alike" },
  { id: randomUUID(), org: "company-a", origin: "https://sub.login.example.invalid", label: "Sub" },
  { id: randomUUID(), org: "company-a", origin: `${SITE}:8443`, label: "Other port" },
  { id: randomUUID(), org: "company-b", origin: SITE, label: "Partner seat" },
];

function hostDouble({ fail = {} } = {}) {
  const sent = [];
  const profiles = {};
  let app;
  const page = (org, tab) => {
    const url = browserCalls(app).findLast(
      (r) => ["show", "navigate"].includes(r.kind) && r.org === org && r.tab === tab && r.url,
    )?.url;
    if (!url) throw Error("Open the selected organization tab");
    return new URL(url);
  };
  const refuse = (command, kind) => {
    const message = fail[`${command}:${kind}`];
    if (message) throw Error(message);
  };
  const commands = {
    browser_login: ({ org, tab, action }) => {
      sent.push(plain({ command: "browser_login", org, tab, action }));
      refuse("browser_login", action.kind);
      const url = page(org, tab);
      if (url.protocol !== "https:") throw Error("Open the HTTPS login page");
      if (action.kind === "review")
        return {
          origin: url.origin,
          ticket: randomUUID(),
          accounts: saved
            .filter((row) => row.org === org && row.origin === url.origin)
            .map(({ id, label }) => ({ id, label })),
        };
      return { filled: true };
    },
    browser_form: ({ org, action }) => {
      sent.push(plain({ command: "browser_form", org, action }));
      refuse("browser_form", action.kind);
      const profile = profiles[org] ?? {};
      if (action.kind === "read") return profile;
      if (action.kind === "save") {
        profiles[org] = Object.fromEntries(
          Object.entries(action.profile).filter(([, value]) => value),
        );
        return null;
      }
      if (action.kind === "preview") {
        const url = page(org, action.tab);
        if (url.protocol !== "https:") throw Error("Contact profiles require an HTTPS page");
        return {
          ticket: randomUUID(),
          url: url.href,
          profile,
          fields: [
            { ref: 3, key: "name" },
            { ref: 5, key: "email" },
            { ref: 8, key: "tel" },
          ]
            .filter((field) => profile[field.key])
            .map((field) => ({ ...field, value: profile[field.key] })),
        };
      }
      return { filled: action.refs.length };
    },
  };
  return {
    commands,
    sent,
    profiles,
    bind(next) {
      app = next;
    },
  };
}

async function site(t, org, name, url, setup) {
  const double = hostDouble(setup);
  const { app, view, h } = await browserApp(t, org, double.commands);
  double.bind(app);
  const section = await openBrowser(view, name);
  await go(view, section, url);
  const tab = await shownTab(app, view, org, url);
  const moved = (next) =>
    view.find(
      () =>
        browserCalls(app).some(
          (r) => ["show", "navigate"].includes(r.kind) && r.tab === tab && r.url === next,
        ),
      `tab moved to ${next}`,
    );
  const dialog = () => view.doc.querySelector('[role="dialog"]');
  const inDialog = (name) =>
    view.find(
      () =>
        [...(dialog()?.querySelectorAll("button") ?? [])].find(
          (b) => b.textContent.trim() === name && !b.disabled,
        ),
      name,
    );
  const settled = (label) =>
    view.find(() => dialog() && !dialog().textContent.includes("확인 중…"), label);
  const alert = () => dialog()?.querySelector('[role="alert"]')?.textContent ?? "";
  const options = async (label) => {
    const trigger = await view.find(
      () => dialog()?.querySelector(`[role="combobox"][aria-label="${label}"]`),
      `${label} select`,
    );
    h.key(trigger, "Enter");
    await view.find(() => view.doc.querySelector('[role="option"]'), `${label} options`);
    return [...view.doc.querySelectorAll('[role="option"]')];
  };
  const pageSteps = () =>
    app.backend.calls
      .filter((c) => c.command === "browser_page" || c.command === "browser_control")
      .map((c) => c.args.request?.kind ?? c.command)
      .filter((kind) => !["show", "hide", "navigate"].includes(kind));
  return { app, view, h, tab, moved, double, dialog, inDialog, settled, alert, options, pageSteps };
}

test("F07-03 the saved-login dialog lists only accounts saved for exactly this site and organization, fills the chosen one once and leaves signing in to the user (page and vault stood in at the browser_login boundary)", async (t) => {
  const s = await site(t, "company-a", "Company A", `${SITE}/signin`);
  assert.deepEqual(s.double.sent, [], "nothing is asked before the user opens the dialog");

  await s.view.click("금고에서 로그인 입력");
  await s.settled("accounts loaded");
  assert.deepEqual(s.double.sent, [
    { command: "browser_login", org: "company-a", tab: s.tab, action: { kind: "review" } },
  ]);
  assert.ok(s.dialog().textContent.includes(`입력할 사이트 ${SITE}`));
  const fill = [...s.dialog().querySelectorAll("button")].find(
    (b) => b.textContent.trim() === "로그인 정보 입력",
  );
  assert.equal(fill.disabled, true, "with two accounts none is chosen for the user");

  const listed = await s.options("저장된 로그인 계정");
  assert.deepEqual(
    listed.map((el) => el.textContent.trim().split(" · ")[0]),
    ["Work admin", "Work billing"],
  );
  for (const hidden of ["Look-alike", "Sub", "Other port", "Partner seat"])
    assert.ok(!s.view.doc.body.textContent.includes(hidden), `${hidden} is not offered`);
  listed[1].click();
  (await s.inDialog("로그인 정보 입력")).click();
  await s.view.find(
    () => s.dialog()?.textContent.includes("로그인 정보를 입력했어요."),
    "filled notice",
  );
  const { ticket } = s.double.sent[1].action;
  assert.match(ticket, /^[0-9a-f-]{36}$/);
  assert.deepEqual(s.double.sent, [
    { command: "browser_login", org: "company-a", tab: s.tab, action: { kind: "review" } },
    {
      command: "browser_login",
      org: "company-a",
      tab: s.tab,
      action: { kind: "fill", ticket, id: saved[1].id },
    },
  ]);
  assert.ok(s.dialog().textContent.includes("사이트에서 로그인과 추가 인증을 완료해 주세요."));
  assert.deepEqual(s.pageSteps(), [], "the screen never clicks, types or submits on the page");

  (await s.inDialog("사이트 확인")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");
  assert.equal(s.double.sent.length, 2, "closing sends nothing more");
  assert.deepEqual(
    s.app.errors.filter(([command]) => command.startsWith("browser_")),
    [],
  );
});

test("F07-03 closing the saved-login dialog sends no fill, a single account is pre-chosen and a site without saved accounts offers nothing to fill", async (t) => {
  const s = await site(t, "company-b", "Company B", `${SITE}/signin`);
  await s.view.click("금고에서 로그인 입력");
  await s.settled("accounts loaded");
  const trigger = s.dialog().querySelector('[role="combobox"][aria-label="저장된 로그인 계정"]');
  assert.ok(trigger.textContent.includes("Partner seat"), "the only account is shown as chosen");
  assert.ok(!s.dialog().textContent.includes("Work admin"));
  await s.inDialog("로그인 정보 입력");
  (await s.inDialog("닫기")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");
  assert.deepEqual(
    s.double.sent.map((c) => c.action.kind),
    ["review"],
    "cancel sends no fill",
  );

  const section = await openBrowser(s.view, "Company B");
  await go(s.view, section, "https://empty.example.invalid/login");
  await s.moved("https://empty.example.invalid/login");
  await s.view.click("금고에서 로그인 입력");
  await s.view.find(
    () => s.dialog()?.textContent.includes("저장된 비밀번호가 없어요."),
    "no saved account notice",
  );
  assert.ok(s.dialog().textContent.includes("입력할 사이트 https://empty.example.invalid"));
  const fill = [...s.dialog().querySelectorAll("button")].find(
    (b) => b.textContent.trim() === "로그인 정보 입력",
  );
  assert.equal(fill.disabled, true);
  assert.deepEqual(
    s.double.sent.map((c) => c.action.kind),
    ["review", "review"],
  );
});

test("F07-03 a saved login that cannot be read or filled shows a plain message in the dialog and is not retried", async (t) => {
  const s = await site(t, "company-b", "Company B", `${SITE}/signin`, {
    fail: { "browser_login:fill": "The login page changed. Review it again" },
  });
  await s.view.click("금고에서 로그인 입력");
  await s.settled("accounts loaded");
  (await s.inDialog("로그인 정보 입력")).click();
  await s.view.find(() => s.alert(), "fill error");
  assert.match(s.alert(), /^로그인 정보를 입력하지 못했어요\./);
  assert.doesNotMatch(s.alert(), /[A-Za-z]{4,}/, "no raw host text");
  assert.ok(!s.dialog().textContent.includes("로그인 정보를 입력했어요."));
  assert.ok(
    ![...s.dialog().querySelectorAll("button")].some(
      (b) => b.textContent.trim() === "로그인 정보 입력",
    ),
    "a used review cannot be filled again",
  );
  assert.deepEqual(
    s.double.sent.map((c) => c.action.kind),
    ["review", "fill"],
  );
  (await s.inDialog("닫기")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");

  const section = await openBrowser(s.view, "Company B");
  await go(s.view, section, "http://plain.example.invalid/login");
  await s.moved("http://plain.example.invalid/login");
  await s.view.click("금고에서 로그인 입력");
  await s.view.find(() => s.alert(), "review error");
  assert.match(s.alert(), /^저장된 로그인을 불러오지 못했어요\./);
  assert.doesNotMatch(s.alert(), /[A-Za-z]{4,}/);
  assert.ok(
    ![...s.dialog().querySelectorAll("button")].some(
      (b) => b.textContent.trim() === "로그인 정보 입력",
    ),
  );
  assert.deepEqual(s.pageSteps(), []);
});

const profileInput = (s, label) =>
  s.view.find(
    () => s.dialog()?.querySelector(`input[aria-label="자동 입력 ${label}"]:not([disabled])`),
    `${label} field`,
  );
const reviewRows = (s) =>
  [...s.dialog().querySelectorAll(".browser-autofill-fields label")].map((row) => {
    const box = row.querySelector('[role="checkbox"]');
    const [name, value] = [...row.querySelectorAll("span > span > *")].map((el) => el.textContent);
    return { box, name, value, checked: box.getAttribute("aria-checked") === "true" };
  });

test("F07-04 my info is saved first, the form review lists what would be filled, and only the fields left checked are sent once without submitting (page and vault stood in at the browser_form boundary)", async (t) => {
  const s = await site(t, "company-a", "Company A", "https://forms.example.invalid/apply");
  assert.deepEqual(s.double.sent, []);

  await s.view.click("내 정보로 폼 채우기");
  s.h.type(await profileInput(s, "이름"), "Ada Example");
  s.h.type(await profileInput(s, "이메일"), "ada@forms.example.invalid");
  assert.deepEqual(s.double.sent, [
    { command: "browser_form", org: "company-a", action: { kind: "read" } },
  ]);
  assert.ok(s.dialog().textContent.includes("Company A 공간"));
  assert.ok(
    !s.dialog().querySelector(".browser-autofill-fields"),
    "an empty profile has no review",
  );

  (await s.inDialog("저장하고 항목 확인")).click();
  await s.view.find(() => s.dialog()?.querySelector(".browser-autofill-fields"), "review");
  assert.deepEqual(s.double.sent.slice(1), [
    {
      command: "browser_form",
      org: "company-a",
      action: {
        kind: "save",
        profile: { name: "Ada Example", email: "ada@forms.example.invalid" },
      },
    },
    { command: "browser_form", org: "company-a", action: { kind: "preview", tab: s.tab } },
  ]);
  assert.ok(s.dialog().textContent.includes("입력할 사이트 https://forms.example.invalid"));
  assert.deepEqual(
    reviewRows(s).map(({ name, value, checked }) => ({ name, value, checked })),
    [
      { name: "이름", value: "Ada Example", checked: true },
      { name: "이메일", value: "ada@forms.example.invalid", checked: true },
    ],
  );
  assert.ok(s.dialog().textContent.includes("제출·약관 동의는 하지 않아요."));
  assert.ok(
    !s.double.sent.some((c) => c.action.kind === "fill"),
    "nothing is filled during the review",
  );

  await s.inDialog("선택한 2개 입력");
  reviewRows(s)[0].box.click();
  (await s.inDialog("선택한 1개 입력")).click();
  await s.view.find(() => s.dialog()?.textContent.includes("1개 항목을 입력했어요."), "result");
  const fills = s.double.sent.filter((c) => c.action.kind === "fill");
  assert.equal(fills.length, 1);
  const preview = s.double.sent.findLast((c) => c.action.kind === "preview");
  assert.deepEqual(fills[0], {
    command: "browser_form",
    org: "company-a",
    action: { kind: "fill", tab: s.tab, ticket: fills[0].action.ticket, refs: [5] },
  });
  assert.match(fills[0].action.ticket, /^[0-9a-f-]{36}$/);
  assert.equal(s.double.sent.indexOf(preview) < s.double.sent.indexOf(fills[0]), true);
  assert.ok(s.dialog().textContent.includes("제출하지 않았으니 웹페이지에서 확인해 주세요."));
  assert.deepEqual(s.pageSteps(), [], "the screen never clicks, types or submits on the page");
  (await s.inDialog("웹페이지 확인")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");
  assert.equal(s.double.sent.filter((c) => c.action.kind === "fill").length, 1);
  assert.deepEqual(
    s.app.errors.filter(([command]) => command.startsWith("browser_")),
    [],
  );
});

test("F07-04 a saved profile opens straight into the review, closing it fills nothing, and a refused fill or an unreadable page shows a plain message without a retry", async (t) => {
  const s = await site(t, "company-b", "Company B", "https://forms.example.invalid/apply", {
    fail: { "browser_form:fill": "Page changed after review" },
  });
  s.double.profiles["company-b"] = { name: "Ada Example", tel: "010-0000-0000" };

  await s.view.click("내 정보로 폼 채우기");
  await s.view.find(() => s.dialog()?.querySelector(".browser-autofill-fields"), "review");
  assert.deepEqual(
    s.double.sent.map((c) => c.action.kind),
    ["read", "preview"],
  );
  assert.deepEqual(
    reviewRows(s).map(({ name, value, checked }) => ({ name, value, checked })),
    [
      { name: "이름", value: "Ada Example", checked: true },
      { name: "연락처", value: "010-0000-0000", checked: true },
    ],
  );
  (await s.inDialog("닫기")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");
  assert.ok(!s.double.sent.some((c) => c.action.kind === "fill"), "cancel fills nothing");

  await s.view.click("내 정보로 폼 채우기");
  (await s.inDialog("선택한 2개 입력")).click();
  await s.view.find(() => s.alert(), "fill error");
  assert.match(s.alert(), /^내 정보를 입력하지 못했어요\./);
  assert.ok(s.alert().includes("자동으로 다시 입력하지 않으니"));
  assert.doesNotMatch(s.alert(), /[A-Za-z]{4,}/, "no raw host text");
  assert.ok(!s.dialog().querySelector(".browser-autofill-fields"), "the used review is gone");
  assert.equal(s.double.sent.filter((c) => c.action.kind === "fill").length, 1);
  assert.deepEqual(s.double.sent.at(-1).action.refs, [3, 8]);
  (await s.inDialog("닫기")).click();
  await s.view.find(() => !s.dialog(), "dialog closed");

  const section = await openBrowser(s.view, "Company B");
  await go(s.view, section, "http://plain.example.invalid/form");
  await s.moved("http://plain.example.invalid/form");
  const before = s.double.sent.length;
  await s.view.click("내 정보로 폼 채우기");
  await s.view.find(() => s.alert(), "review error");
  assert.match(s.alert(), /^입력할 항목을 확인하지 못했어요\./);
  assert.doesNotMatch(s.alert(), /[A-Za-z]{4,}/);
  assert.deepEqual(
    s.double.sent.slice(before).map((c) => c.action.kind),
    ["read", "preview"],
  );
  assert.deepEqual(s.pageSteps(), []);
});

test("F07-04 my info that cannot be read shows a plain message and offers nothing to fill", async (t) => {
  const s = await site(t, "company-a", "Company A", "https://forms.example.invalid/apply", {
    fail: { "browser_form:read": "Cannot read contact profile" },
  });
  await s.view.click("내 정보로 폼 채우기");
  await s.view.find(() => s.alert(), "profile error");
  assert.match(s.alert(), /^내 정보를 불러오지 못했어요\./);
  assert.doesNotMatch(s.alert(), /[A-Za-z]{4,}/);
  assert.ok(
    ![...s.dialog().querySelectorAll("button")].some((b) =>
      /입력$|저장하고 항목 확인|내 정보 수정/.test(b.textContent.trim()),
    ),
    "nothing can be saved or filled",
  );
  assert.deepEqual(
    s.double.sent.map((c) => c.action.kind),
    ["read"],
  );
});
