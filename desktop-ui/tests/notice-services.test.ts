import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { noticeLink } from "../src/lib/inbox-notice-map.ts";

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
  const prefixes = read("../../connectors/notice-links.json");
  const { notificationDeclarations } = await import(
    "../../src-tauri/declarations/services/index.ts"
  );
  for (const declaration of Object.values(notificationDeclarations)) {
    const template = declaration.does.notifications.urlTemplate;
    prefixes[declaration.inboxService] = template.split("{{")[0];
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
