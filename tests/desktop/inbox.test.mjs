import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { serviceBundle } from "../../desktop-ui/src/features/artifacts/author.ts";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const org = "personal";
const directory = (accounts, connectorBindings) => ({
  current: org,
  organizations: [{ id: org, name: "Personal", color: "#487b69" }],
  accounts,
  connectorBindings,
  defaults: [],
});

async function choose(view, h, label, option) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
}

async function install(app, provider) {
  const bundle = serviceBundle(provider);
  const item = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: org },
      bundle,
    },
  });
  return { item, bundle };
}

async function connectorCalls(app) {
  const text = await readFile(join(app.root, "fixture-connector-calls.jsonl"), "utf8").catch(
    () => "",
  );
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function openSettings(view) {
  await view.click("알림함");
  await view.click("수집 설정");
}

async function register(view, h, name, { account, target } = {}) {
  await choose(view, h, "커넥터", name);
  if (account) await choose(view, h, "계정", account);
  if (target) await view.field("채널·페이지·파일 ID", target);
  await view.click("소스 등록");
}

const cards = (view) =>
  [...view.doc.querySelectorAll(".inbox-list .notice-chat-card")].map((el) => el.textContent);

async function servicesApp(t, providers) {
  const app = await openApp(t, { language: "ko" });
  const accounts = [];
  const bindings = [];
  const installed = {};
  for (const provider of providers) {
    const { item, bundle } = await install(app, provider);
    const service = provider === "googleGmail" ? "google-gmail" : provider;
    const id = crypto.randomUUID();
    accounts.push({
      id,
      owner: org,
      label: `${bundle.manifest.name} account`,
      scope: [org],
      service,
    });
    bindings.push({
      connectorId: item.id,
      organization: org,
      origin: new URL(bundle.manifest.baseUrl).origin,
      service,
      keyId: id,
    });
    installed[provider] = { item, bundle, account: id, label: `${bundle.manifest.name} account` };
  }
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: directory(accounts, bindings),
  });
  const view = await app.restart();
  return { app, view, h: ui(view), installed };
}

test("a Slack vault account installs and binds its inbox preset before the first collection", async (t) => {
  const account = {
    id: "slack-key",
    owner: org,
    scope: [org],
    label: "Team Slack",
    service: "slack",
  };
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory([account], []) },
  });
  const { view } = app;
  const list = () =>
    app.backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: org } },
    });
  assert.equal(
    (await list()).some((row) => row.bundle.manifest.provider === "slack"),
    false,
  );
  await openSettings(view);
  await view.button("Gmail 커넥터 연결");
  await view.button("Telegram 커넥터 연결");
  assert.equal(ui(view).byText("button", "백그라운드 수집 켜기"), undefined);
  await register(view, ui(view), "Slack", { account: account.label, target: "C123" });
  await view.find(
    () => view.doc.querySelector(".inbox-settings article")?.textContent.includes("Slack"),
    "installed Slack source",
  );
  await view.click("백그라운드 수집 켜기");
  await view.click("백그라운드 수집 끄기");
  await view.button("백그라운드 수집 켜기");
  const installed = (await list()).filter((row) => row.bundle.manifest.provider === "slack");
  assert.equal(installed.length, 1);
  const [item] = installed;
  assert.equal(item.origin, "local:inbox/personal/slack");
  const saved = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.deepEqual(saved.connectorBindings, [
    {
      connectorId: item.id,
      organization: org,
      keyId: account.id,
      service: "slack",
      origin: "https://slack.com",
    },
  ]);
  const [source] = await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: org },
  });
  assert.equal(source.connector, item.id);
  assert.equal(source.revision, item.revision);
  assert.equal(source.target, "C123");
  await view.click("지금 수집");
  await view.find(
    () => cards(view).some((c) => c.includes("Channel review")),
    "Slack notification",
  );
  assert.ok((await connectorCalls(app)).some((call) => call.account === account.id));
});

test("a migrated Slack account guides the user back to the vault and hides unrelated keys", async (t) => {
  const key = {
    id: "old",
    owner: org,
    scope: [org],
    label: "Old Slack",
    service: "slack",
    needsReconnect: true,
  };
  const other = {
    ...key,
    id: "other",
    label: "Other key",
    service: "figma",
    needsReconnect: false,
  };
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory([key, other], []) },
  });
  const { view } = app;
  await openSettings(view);
  const h = ui(view);
  await choose(view, h, "커넥터", "Slack");
  await view.button("계정·금고에서 키 등록");
  assert.ok(app.text().includes("이관된 계정이 있어요."));
  assert.ok(view.doc.querySelector('input[placeholder="C01234567"]'));
  h.key(view.doc.querySelector('[role="combobox"][aria-label="계정"]'), "Enter");
  await view.find(() => h.byText('[role="option"]', "커넥터에 연결한 계정"), "account options");
  assert.equal(view.doc.querySelectorAll('[role="option"]').length, 1);
});

test("vault accounts become Slack, Notion, Figma and Gmail notice sources whose collected notices fill the inbox", async (t) => {
  const { app, view, h, installed } = await servicesApp(t, [
    "slack",
    "notion",
    "figma",
    "googleGmail",
  ]);
  await openSettings(view);
  const targets = {
    slack: "C123",
    notion: "8288c24c-fb91-44bb-a637-c055110f74b5",
    figma: "DesignFile",
    googleGmail: "",
  };
  for (const [provider, target] of Object.entries(targets)) {
    const { bundle, label } = installed[provider];
    await register(view, h, bundle.manifest.name, { account: label, target });
    await view.find(
      () =>
        [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
          a.textContent.includes(bundle.manifest.name),
        ),
      `${provider} source`,
    );
  }
  const sources = await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: org },
  });
  assert.deepEqual(Object.fromEntries(sources.map((s) => [s.service, s.target])), {
    slack: "C123",
    notion: targets.notion,
    figma: "DesignFile",
    gmail: "",
  });
  await view.click("지금 수집");
  for (const title of ["Channel review", "Page review", "Design review", "Fixture mail"])
    await view.find(() => cards(view).some((c) => c.includes(title)), title);
  const calls = await connectorCalls(app);
  const byAccount = new Map(Object.values(installed).map((v) => [v.account, v]));
  assert.ok(calls.length >= 4);
  assert.ok(calls.every((c) => byAccount.has(c.account)));
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.ok(
    calls.some(
      (c) => c.url.startsWith("https://api.notion.com/") && c.url.includes(targets.notion),
    ),
  );
  assert.ok(
    calls.some((c) => c.url.startsWith("https://api.figma.com/") && c.url.includes("DesignFile")),
  );
});

async function collected(t, providers, targets) {
  const env = await servicesApp(t, providers);
  await openSettings(env.view);
  for (const provider of providers) {
    const { bundle, label } = env.installed[provider];
    await register(env.view, env.h, bundle.manifest.name, {
      account: label,
      target: targets[provider],
    });
    await env.view.find(
      () =>
        [...env.view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
          a.textContent.includes(bundle.manifest.name),
        ),
      `${provider} source`,
    );
  }
  await env.view.click("수집 설정");
  await env.view.click("지금 수집");
  return env;
}

test("the inbox screen lists every source together, filters by service, importance and search, and keeps read state", async (t) => {
  const { app, view, h } = await collected(t, ["slack", "googleGmail"], { slack: "C123" });
  await view.find(
    () =>
      cards(view).some((c) => c.includes("Channel review")) &&
      cards(view).some((c) => c.includes("Fixture mail")),
    "both services in one list",
  );
  const rows = await app.backend.invoke("inbox_action", {
    request: {
      kind: "list",
      organization: org,
      search: "",
      unread: false,
      includeHidden: false,
      offset: 0,
    },
  });
  assert.equal(rows.find((r) => r.title === "Fixture mail").bucket, "important");
  assert.equal(rows.find((r) => r.title === "Channel review").bucket, "normal");
  await choose(view, h, "알림 보기", "중요");
  await view.find(
    () =>
      cards(view).length === 1 &&
      cards(view)[0].includes("Fixture mail") &&
      cards(view)[0].includes("중요 메일"),
    "important mail only",
  );
  await choose(view, h, "알림 보기", "읽지 않음");
  await choose(view, h, "알림 서비스", "Slack");
  await view.find(
    () => cards(view).length === 1 && cards(view)[0].includes("Channel review"),
    "Slack only",
  );
  await choose(view, h, "알림 서비스", "모든 서비스");
  const search = await view.find(
    () => view.doc.querySelector('input[aria-label="알림 검색"]'),
    "search field",
  );
  h.type(search, "before friday");
  await view.find(
    () => cards(view).length === 1 && cards(view)[0].includes("Fixture mail"),
    "search by body",
  );
  h.type(search, "missing-string");
  await view.find(
    () => view.doc.body.textContent.includes("선택한 조건의 알림이 없어요"),
    "empty search",
  );
  h.type(search, "");
  await view.find(() => cards(view).length === 2, "search cleared");
  const mail = () =>
    [...view.doc.querySelectorAll(".inbox-list .notice-chat-card")].find((c) =>
      c.textContent.includes("Fixture mail"),
    );
  mail().querySelector('button[aria-label="읽음으로 표시"]').click();
  await view.find(() => cards(view).length === 1 && !mail(), "read mail leaves the unread view");
  await choose(view, h, "알림 보기", "전체 알림");
  await view.find(
    () => mail()?.querySelector('button[aria-label="읽지 않음으로 표시"]'),
    "read state kept",
  );
  const reopened = await app.restart();
  await reopened.click("알림함");
  await reopened.find(
    () => cards(reopened).length === 1 && cards(reopened)[0].includes("Channel review"),
    "read state after restart",
  );
});

function slackSearch() {
  const base = Math.floor(Date.now() / 1000) - 3600;
  const ts = (n) => `${String(base + n)}.123456`;
  const message = (n, text, user = "U2", channel = "C1", thread = null) => ({
    ts: ts(n),
    text,
    user,
    channel: {
      id: channel,
      name: channel === "C1" ? "dev" : "direct",
      is_im: channel.startsWith("D"),
    },
    permalink: `https://example.invalid/archives/${channel}/p${ts(n).replace(".", "")}${thread === null ? "" : `?thread_ts=${ts(thread)}&cid=${channel}`}`,
  });
  const mention = message(10, "<@U1> can you approve?");
  const own = message(1, "I joined this thread", "U1", "C1", 0);
  const channelKey = "in:<#C1> -from:me";
  const data = {
    "<@U1>": [mention],
    "to:me": [message(11, "Direct message", "U3", "D1"), mention],
    '"박민지님" -from:me': [],
    '"민지님" -from:me': [message(12, "민지님 please review")],
    "from:me": [own, message(3, "DM sent by me", "U1", "D1")],
    [channelKey]: [
      mention,
      message(13, "Reply on my thread", "U4", "C1", 0),
      message(20, "The plan starts here"),
      message(21, "Latest channel update", "U5", "C1", 20),
      own,
    ],
    reply: { channel: "C1", thread_ts: ts(0), text: "Reviewed" },
  };
  return { data, message, channelKey };
}

test("Slack collection brings mentions, direct messages, replies in my threads, my name and one entry per channel discussion", async (t) => {
  const { data, message, channelKey } = slackSearch();
  const { app, view } = await (async () => {
    const env = await servicesApp(t, ["slack"]);
    await writeFile(join(env.app.root, "slack-search.json"), JSON.stringify(data));
    await openSettings(env.view);
    await register(env.view, env.h, "Slack", { account: env.installed.slack.label });
    await env.view.find(
      () => env.view.doc.querySelector(".inbox-settings article"),
      "Slack source",
    );
    await env.view.click("수집 설정");
    await env.view.click("지금 수집");
    return env;
  })();
  const text = () => cards(view).join("\n");
  await view.find(() => text().includes("Reply on my thread"), "my thread reply");
  for (const expected of ["Direct message", "민지님 please review", "can you approve?"])
    assert.ok(text().includes(expected), expected);
  assert.equal(cards(view).filter((c) => c.includes("Latest channel update")).length, 1);
  assert.ok(!text().includes("DM sent by me"));
  const list = async () =>
    app.backend.invoke("inbox_action", {
      request: {
        kind: "list",
        organization: org,
        search: "",
        unread: false,
        includeHidden: true,
        offset: 0,
      },
    });
  assert.equal((await list()).length, 5);
  data[channelKey].push(message(22, "New channel update", "U4", "C1", 20));
  await writeFile(join(app.root, "slack-search.json"), JSON.stringify(data));
  await view.click("지금 수집");
  await view.find(() => text().includes("New channel update"), "updated channel discussion");
  assert.equal((await list()).length, 5);
  const calls = await connectorCalls(app);
  assert.ok(calls.length > 0);
  assert.ok(
    calls.every(
      (c) =>
        new URL(c.url).hostname === "slack.com" &&
        !c.url.includes("chat.postMessage") &&
        !c.url.includes("conversations.replies"),
    ),
  );
});

test("a Slack reply and Notion and Figma comments go out once per notice after review, and later drafts never send again", async (t) => {
  const { app, view } = await collected(t, ["slack", "notion", "figma"], {
    slack: "C123",
    notion: "8288c24c-fb91-44bb-a637-c055110f74b5",
    figma: "DesignFile",
  });
  const posts = async () => (await connectorCalls(app)).filter((c) => c.method === "POST");
  const card = (title) =>
    [...view.doc.querySelectorAll(".inbox-list .notice-chat-card")].find((c) =>
      c.textContent.includes(title),
    );
  const dialog = () => view.doc.querySelector(".notice-reply-dialog");
  async function compose(title, text) {
    const target = await view.find(() => card(title), title);
    [...target.querySelectorAll("button")].find((b) => b.textContent.includes("답장하기")).click();
    const box = await view.find(
      () => dialog()?.querySelector('textarea[aria-label="답장 내용"]'),
      "reply text",
    );
    ui(view).type(box, text);
    await view.click("답장 검토");
    await view.find(
      () => dialog()?.textContent.includes(text) && !dialog().querySelector("textarea"),
      "reviewed reply",
    );
  }
  const titles = { slack: "Channel review", notion: "Page review", figma: "Design review" };
  await view.find(() => Object.values(titles).every((title) => card(title)), "replyable notices");
  await compose(titles.slack, "Looks ready");
  await view.click("취소");
  await view.find(() => !dialog(), "closed without sending");
  assert.deepEqual(await posts(), []);
  let sent = 0;
  for (const title of Object.values(titles)) {
    await compose(title, "Reviewed");
    await view.click("확인 후 전송");
    await view.find(() => dialog()?.textContent.includes("답장을 보냈어요."), `${title} sent`);
    sent += 1;
    assert.equal((await posts()).length, sent);
    await view.click("닫기");
    await view.find(() => !dialog(), "closed");
    await view.find(() => !card(title), `${title} leaves the unread view after the reply`);
  }
  const hosts = (await posts()).map((c) => new URL(c.url).hostname).sort();
  assert.deepEqual(hosts, ["api.figma.com", "api.notion.com", "slack.com"]);
  const rows = await app.backend.invoke("inbox_action", {
    request: {
      kind: "list",
      organization: org,
      search: "",
      unread: false,
      includeHidden: true,
      offset: 0,
    },
  });
  for (const row of rows) {
    assert.equal(row.replyState, "sent");
    await assert.rejects(
      app.backend.invoke("inbox_action", {
        request: { kind: "draftReply", organization: org, id: row.id, text: "Changed wording" },
      }),
      /already sent/,
    );
  }
  assert.equal((await posts()).length, 3);
});

test("today's calendar snapshot shows on Today once across connections even after it is read, and a connection that cannot sync is listed apart", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const ids = ["a", "b", "c"];
  const accounts = [];
  const bindings = [];
  for (const id of ids) {
    const bundle = serviceBundle("googleCalendar");
    bundle.manifest = {
      ...bundle.manifest,
      packageId: `google-calendar-${id}`,
      name: `Calendar ${id}`,
    };
    const item = await app.backend.invoke("artifact_library", {
      request: {
        op: "create",
        requestId: crypto.randomUUID(),
        context: { organization: org },
        bundle,
      },
    });
    accounts.push({
      id,
      owner: org,
      label: `Account ${id}`,
      scope: [org],
      service: `google-calendar-${id}`,
    });
    bindings.push({
      connectorId: item.id,
      organization: org,
      origin: new URL(bundle.manifest.baseUrl).origin,
      service: `google-calendar-${id}`,
      keyId: id,
    });
  }
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: directory(accounts, bindings),
  });
  const view = await app.restart();
  const h = ui(view);
  await openSettings(view);
  for (const id of ids) {
    await register(view, h, `Calendar ${id}`, { account: `Account ${id}` });
    await view.find(
      () =>
        [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
          a.textContent.includes(`Calendar ${id}`),
        ),
      `calendar ${id}`,
    );
  }
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: directory(accounts, bindings.slice(0, 2)),
  });
  const sources = await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: org },
  });
  for (const s of sources) {
    const result = app.backend.invoke("inbox_sync", { organization: org, id: s.id });
    if (s.name === "Calendar c") await assert.rejects(result);
    else await result;
  }
  const agenda = await app.backend.invoke("inbox_action", {
    request: { kind: "calendarAgenda", organizations: [org] },
  });
  assert.deepEqual(
    agenda.events.map((e) => e.title),
    ["Team review"],
  );
  assert.deepEqual(agenda.unavailable, ["Calendar c"]);
  await app.backend.invoke("inbox_action", {
    request: { kind: "mark", organization: org, id: agenda.events[0].id, action: "read" },
  });
  const today = await app.restart();
  await today.click("오늘");
  const group = await today.find(
    () => today.doc.querySelector('[aria-label="캘린더 알림 묶음"]'),
    "calendar on Today",
  );
  await today.find(() => group.textContent.includes("Team review"), "read event still on Today");
  assert.equal(group.querySelectorAll(".notice-chat-card").length, 1);
  const calendar = await today.find(
    () => today.doc.querySelector('[aria-label="연결된 캘린더 일정"]'),
    "journal calendar",
  );
  await today.find(() => calendar.textContent.includes("Team review"), "event in journal agenda");
  await today.click("캘린더 연결 상태 1개");
  await today.find(
    () =>
      today.doc
        .querySelector('[aria-label="캘린더 연결 상태"]')
        ?.textContent.includes("Calendar c"),
    "unsynced connection apart",
  );
  const gets = (await connectorCalls(app)).filter((c) => c.method === "GET");
  assert.ok(gets.every((c) => ["a", "b"].includes(c.account)));
});

async function connectTelegram(view) {
  await view.click("Telegram 커넥터 연결");
  await view.field("Telegram API ID", "12345");
  await view.field("Telegram API hash", "0123456789abcdef0123456789abcdef");
  await view.field("Phone number", "+10000000000");
  await view.click("Request verification code");
  await view.field("Verification code", "11111");
  await view.click("Continue sign-in");
  await view.field("Telegram password", "synthetic-password");
  await view.click("Continue sign-in");
  const channel = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")].find((l) => l.textContent.trim() === "Build channel"),
    "channel choice",
  );
  channel.querySelector("button, input").click();
  await view.click("Save Telegram connection");
  await view.find(
    () => view.doc.body.textContent.includes("Telegram account connected."),
    "connected",
  );
}

for (const name of ["Gmail", "Google Calendar", "Telegram"]) {
  test(`quick ${name} sign-in refreshes the selected preset and reuses the new binding without reopening settings`, async (t) => {
    const app = await openApp(t, {
      language: "ko",
      sections: { organizations: directory([], []) },
    });
    const { view } = app;
    view.doc.documentElement.lang = "ko";
    await openSettings(view);
    await choose(view, ui(view), "커넥터", name);
    if (name === "Telegram") await connectTelegram(view);
    else {
      await view.click(`${name} 커넥터 연결`);
      await view.click("Google로 로그인");
      await view.find(() => app.text().includes(`${name} 계정을 연결했어요.`), "signed in");
    }
    const writes = () =>
      app.backend.calls.filter(
        (c) => c.command === "write_profile_section" && c.args.section === "organizations",
      ).length;
    const before = writes();
    await view.click("소스 등록");
    await view.find(
      () => view.doc.querySelector(".inbox-settings article")?.textContent.includes(name),
      "connected source",
    );
    assert.equal(writes(), before);
    const installs = app.backend.calls.filter(
      (c) => c.command === "artifact_library" && c.args.request.op === "install",
    );
    assert.equal(installs.length, 1);
    const [source] = await app.backend.invoke("inbox_action", {
      request: { kind: "sources", organization: org },
    });
    const saved = await app.backend.invoke("read_profile_section", { section: "organizations" });
    assert.equal(source.connector, saved.connectorBindings[0].connectorId);
    assert.equal(source.account, saved.accounts[0].id);
  });
}

test("a Telegram account signed in from the connectors page becomes a notice source that collects unread messages from the chosen channel", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations: directory([], []) } });
  const view = app.view;
  const h = ui(view);
  h.key(await view.button("더 보기"), "Enter");
  (await view.find(() => h.byText('[role="menuitem"]', "커넥터"), "connectors menu item")).click();
  const row = await view.find(
    () =>
      [...view.doc.querySelectorAll("article")].find(
        (a) => a.querySelector("strong")?.textContent.trim() === "Telegram",
      ),
    "Telegram connector row",
  );
  [...row.querySelectorAll("button")].find((b) => b.textContent.includes("설정")).click();
  await connectTelegram(view);
  h.key(view.doc.activeElement ?? view.doc.body, "Escape");
  await openSettings(view);
  await register(view, h, "Telegram", { account: "Telegram" });
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
        a.textContent.includes("Telegram"),
      ),
    "Telegram source",
  );
  await view.click("수집 설정");
  await view.click("지금 수집");
  await view.find(
    () => cards(view).some((c) => c.includes("Unread build notice")),
    "unread channel message",
  );
  await choose(view, h, "알림 서비스", "Telegram");
  assert.equal(cards(view).length, 1);
  const calls = await connectorCalls(app);
  assert.ok(
    calls.length > 0 && calls.every((c) => new URL(c.url).hostname === "telegram.org" && c.account),
  );
});

test("Gmail notice cards show distinct relation labels for important and normal mail", async (t) => {
  const { app } = await collected(t, ["googleGmail"], {});
  const [source] = await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: org },
  });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  db.prepare(
    "INSERT INTO notices(source,external,sender,title,body,place,reply_target,attention,important) VALUES(?,'normal-mail-1','news@example.com','Weekly digest','All clear','','',0,0)",
  ).run(source.id);
  db.close();
  const view = await app.restart();
  await view.click("알림함");
  const cardByTitle = (title) =>
    [...view.doc.querySelectorAll(".inbox-list .notice-chat-card")].find((el) =>
      el.textContent.includes(title),
    );
  await view.find(
    () => cardByTitle("Fixture mail") && cardByTitle("Weekly digest"),
    "both Gmail cards rendered",
  );
  assert.equal(
    cardByTitle("Fixture mail").querySelector(".notice-relation")?.textContent.trim(),
    "중요 메일",
  );
  assert.equal(
    cardByTitle("Weekly digest").querySelector(".notice-relation")?.textContent.trim(),
    "새 메일",
  );
});

test("inbox notices display timestamp and original link when present, open saved URLs before service defaults, and record manual sync check time", async (t) => {
  const { data } = slackSearch();
  const { app, view, h, installed } = await servicesApp(t, ["slack", "googleGmail"]);
  await writeFile(join(app.root, "slack-search.json"), JSON.stringify(data));
  await openSettings(view);
  await register(view, h, installed.slack.bundle.manifest.name, {
    account: installed.slack.label,
  });
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
        a.textContent.includes(installed.slack.bundle.manifest.name),
      ),
    "Slack source",
  );
  await register(view, h, installed.googleGmail.bundle.manifest.name, {
    account: installed.googleGmail.label,
  });
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".inbox-settings article")].some((a) =>
        a.textContent.includes(installed.googleGmail.bundle.manifest.name),
      ),
    "Gmail source",
  );
  const sourceCards = (doc = view.doc) => [
    ...doc.querySelectorAll(".inbox-settings article.tool-card"),
  ];
  assert.equal(sourceCards().length, 2);
  for (const card of sourceCards()) {
    assert.ok(card.textContent.includes("아직 수집하지 않았어요"), card.textContent);
  }
  await view.click("지금 수집");
  await view.find(
    () =>
      sourceCards().length === 2 &&
      sourceCards().every(
        (card) =>
          card.textContent.includes("마지막 확인 ") &&
          !card.textContent.includes("아직 수집하지 않았어요") &&
          !card.textContent.includes("Invalid Date"),
      ),
    "manual sync check time displayed on source cards",
  );
  const cardByTitle = (title) =>
    [...view.doc.querySelectorAll(".inbox-list .notice-chat-card")].find((el) =>
      el.textContent.includes(title),
    );
  await view.find(
    () => cardByTitle("can you approve?") && cardByTitle("Fixture mail"),
    "Slack and Gmail cards rendered",
  );
  const slackCard = cardByTitle("can you approve?");
  const slackTime = slackCard.querySelector("time.notice-chat-time");
  assert.ok(slackTime, "slack time element");
  const slackDateTime = slackTime.getAttribute("datetime");
  assert.ok(slackDateTime && Number.isFinite(Date.parse(slackDateTime)), slackDateTime);
  const slackTitleAttr = slackTime.getAttribute("title");
  assert.ok(slackTitleAttr && !slackTitleAttr.includes("Invalid Date"), slackTitleAttr);
  const slackAge = slackTime.textContent.trim();
  assert.ok(
    slackAge && slackAge !== "시간 확인 안 됨" && !slackAge.includes("Invalid Date"),
    slackAge,
  );
  const originalLink = slackCard.querySelector('a[aria-label="원문 보기"]');
  assert.ok(originalLink, "원문 보기 link rendered for https:// notice");
  assert.ok(originalLink.textContent.includes("원문 보기"));
  assert.equal(originalLink.getAttribute("href"), data["<@U1>"][0].permalink);
  originalLink.click();
  const boundaryDeadline = Date.now() + 5000;
  let openedUrlCall = null;
  while (Date.now() < boundaryDeadline) {
    const raw = await readFile(join(app.root, "fixture-boundary-calls.jsonl"), "utf8").catch(
      () => "",
    );
    openedUrlCall = raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((row) => row.command === "chrome_open_url");
    if (openedUrlCall) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(openedUrlCall, "inbox_open triggers chrome_open_url");
  assert.equal(openedUrlCall.args.organizationId, org);
  assert.equal(openedUrlCall.args.url, data["<@U1>"][0].permalink);
  assert.deepEqual(
    app.errors.filter(([cmd]) => cmd.startsWith("inbox_") || cmd === "chrome_open_url"),
    [],
  );
  assert.equal(view.doc.querySelector('.notification-inbox [role="alert"]'), null);
  const gmailCard = cardByTitle("Fixture mail");
  const gmailTime = gmailCard.querySelector("time.notice-chat-time");
  assert.ok(gmailTime, "gmail time element");
  assert.equal(gmailTime.textContent.trim(), "시간 확인 안 됨");
  assert.equal(gmailTime.getAttribute("datetime"), null);
  assert.equal(gmailTime.getAttribute("title"), null);
  assert.equal(
    gmailCard.querySelector('a[aria-label="원문 보기"]')?.getAttribute("href"),
    "https://mail.google.com/mail/u/0/#inbox/m1",
  );
  assert.ok(gmailCard.textContent.includes("원문 보기"));
  const reopened = await app.restart();
  await openSettings(reopened);
  await reopened.find(
    () =>
      sourceCards(reopened.doc).length === 2 &&
      sourceCards(reopened.doc).every(
        (card) =>
          card.textContent.includes("마지막 확인 ") &&
          !card.textContent.includes("아직 수집하지 않았어요") &&
          !card.textContent.includes("Invalid Date"),
      ),
    "manual sync check time kept after restart",
  );
});

test("all organizations keeps the inbox global while connections and sources follow the settings picker", async (t) => {
  const account = {
    id: "team-key",
    owner: "team",
    scope: ["team"],
    label: "Team Slack",
    service: "slack",
  };
  const organizations = directory([account], []);
  organizations.current = null;
  organizations.organizations.push({
    id: "team",
    name: "Team",
    color: organizations.organizations[0].color,
  });
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const { view } = app;
  await openSettings(view);
  const panel = await view.find(() => view.doc.querySelector(".inbox-settings"), "settings");
  const picker = panel.querySelector('[aria-label="설정할 조직"]');
  assert.ok(picker, "inline organization picker");
  assert.equal(picker.textContent, "Personal");
  assert.ok(!panel.textContent.includes("조직을 선택하면 수집 계정을 추가할 수 있어요."));
  const h = ui(view);
  await view.button("Gmail 커넥터 연결");
  await view.button("Telegram 커넥터 연결");
  await choose(view, h, "설정할 조직", "Team");
  for (const name of ["Gmail", "Google Calendar", "Telegram"]) {
    await view.click(`${name} 커넥터 연결`);
  }
  const installs = () =>
    app.backend.calls.filter(
      (c) => c.command === "artifact_library" && c.args.request.op === "install",
    );
  await view.find(() => installs().length === 3, "three connector installations");
  assert.deepEqual(
    installs().map((c) => c.args.request.context.organization),
    ["team", "team", "team"],
  );
  await register(view, h, "Slack", { account: account.label, target: "C123" });
  await view.find(
    () => panel.querySelector("article")?.textContent.includes("Slack"),
    "team source",
  );
  await view.button("백그라운드 수집 켜기");
  const sources = (organization) =>
    app.backend.invoke("inbox_action", { request: { kind: "sources", organization } });
  assert.equal((await sources("team"))[0].account, account.id);
  assert.deepEqual(await sources(org), []);
  await choose(view, h, "설정할 조직", "Personal");
  await view.button("Gmail 커넥터 연결");
  await view.button("Telegram 커넥터 연결");
  assert.equal(panel.querySelector("article")?.textContent, undefined);
  assert.equal(h.byText("button", "백그라운드 수집 켜기")?.textContent, undefined);
  assert.equal(
    (await app.backend.invoke("read_profile_section", { section: "organizations" })).current,
    null,
  );
});
