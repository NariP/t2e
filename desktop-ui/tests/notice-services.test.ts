import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { noticeLink } from "../src/lib/inbox-notice-map.ts";
import { noticeCardDisplay, noticeDisplay } from "../src/lib/notice-display.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("notice declarations preserve homes, icons, display kind and connector prefixes", async () => {
  const homes = {
    slack: "https://app.slack.com/",
    gmail: "https://mail.google.com/",
    notion: "https://www.notion.so/",
    figma: "https://www.figma.com/files/",
    telegram: "https://web.telegram.org/",
    calendar: "https://calendar.google.com/",
    "google-calendar": "https://calendar.google.com/",
  };
  for (const [id, url] of Object.entries(homes)) assert.equal(noticeLink(id, null), url);
  const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const rows: Record<string, string>[] = read("../../src-tauri/declarations/notice-services.json");
  const icons = { slack: "slack.png", notion: "notion.svg", figma: "figma.svg" };
  const field = (key: string) =>
    Object.fromEntries(rows.filter((row) => row[key]).map((row) => [row.id, row[key]]));
  assert.deepEqual(field("brandIcon"), icons);
  assert.equal(field("displayKind").gmail, "mail");
  const prefixes: Record<string, string> = {};
  const { notificationDeclarations } = await import(
    "../../src-tauri/declarations/services/index.ts"
  );
  for (const declaration of Object.values(notificationDeclarations)) {
    if (
      "schedule" in declaration.does ||
      ("collector" in declaration.does && declaration.does.collector)
    )
      continue;
    if ("mime" in declaration.does) {
      prefixes[declaration.inboxService] = declaration.does.mime.urlTemplate.split("{{")[0];
      continue;
    }
    if ("urlTemplate" in declaration.does.notifications) {
      const template = declaration.does.notifications.urlTemplate;
      if (template) prefixes[declaration.inboxService] = template.split("{{")[0];
      else assert.equal(field("noticeLinkPrefix")[declaration.inboxService], undefined);
    }
  }
  assert.deepEqual(field("noticeLinkPrefix"), prefixes);
});

test("a synthetic notice service supplies the rendered brand and fallback link", async (t) => {
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import services from "../../src-tauri/declarations/notice-services.json" with { type: "json" };
      import { NoticeService } from "./components/notice-service";
      import { noticeLink } from "./lib/inbox-notice-map";
      services.push({id:"sample",names:{en:"Sample",ko:"Sample"},brandIcon:"sample.svg",homeUrl:"https://example.invalid/"});
    `,
    component:
      '<a href={noticeLink("sample",null)}><NoticeService service="sample" label="fallback" /></a>',
    invoke: async () => null,
  });
  assert.equal(view.doc.querySelector("img")?.getAttribute("src"), "/brand/services/sample.svg");
  assert.equal(view.doc.querySelector("button")?.getAttribute("aria-label"), "Sample");
  assert.equal(view.doc.querySelector("a")?.getAttribute("href"), "https://example.invalid/");
});

for (const lang of ["en", "ko"] as const) {
  test(`Slack IDs fall back to a message title and channel in ${lang}`, (ctx) => {
    ctx.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(lang);
    const t = textFor(lang);

    const notice = noticeDisplay({
      service: "slack",
      title: "U123456789",
      body: "<#C123456789>",
    });
    assert.equal(notice.title, t("New Slack message", "Slack 새 메시지"));
    assert.equal(notice.body, t("Channel", "대화방"));
  });
}

test("a notice card without its own summary", () => {
  const run = (t: Text) => {
    const notice = {
      id: "n",
      service: "mail",
      title: "Hello",
      body: "Body",
      timestamp: "2026-01-01T00:00:00Z",
    };
    return [
      noticeCardDisplay({ ...notice, classification: { label: "spam" } } as never, t).body,
      noticeCardDisplay({ ...notice, archived: true } as never, t).body,
      noticeCardDisplay(
        { ...notice, summary: { status: "ready", request: "Reply", evidence: "Asked" } } as never,
        t,
      ).body,
      noticeCardDisplay({ ...notice, summary: { status: "failed" } } as never, t).body,
      noticeCardDisplay({ ...notice, summary: { status: "pending" } } as never, t).body,
    ];
  };
  assert.deepEqual(run(textFor("ko")), [
    "광고·스팸은 자동 요약하지 않아요.",
    "보관한 알림은 원문에서 확인해 주세요.",
    "근거 · Asked",
    "AI 요약을 불러오지 못했어요. 원문에서 확인해 주세요.",
    "AI 요약을 준비하고 있어요.",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Ads and spam aren't summarized automatically.",
    "Check archived notifications in the original.",
    "Basis · Asked",
    "Couldn't load the AI summary. Check the original.",
    "Preparing the AI summary…",
  ]);
});
