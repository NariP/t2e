import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";

async function shell(t: TestContext, language: Language) {
  const view = await renderComponent(t, {
    setup: `
      import App from "./App";
      import { setDisplayLanguage } from "./lib/error-text";
      import { setOrganizations } from "./lib/orgs";
      setDisplayLanguage(${JSON.stringify(language)});
      setOrganizations([{ id: "personal", name: "Personal" }]);
    `,
    component: "<App />",
    invoke: async (command: string) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "workspace_query") return { revision: "1", rows: {} };
      if (command === "artifact_library") return [];
      return null;
    },
  });
  const doc = view.doc;
  const labels = (selector: string) =>
    [...doc.querySelectorAll(selector)].map((node) => node.getAttribute("aria-label"));
  const settings = async (name: string) => {
    const button = doc.querySelector(`.sidebar-bottom [aria-label="${name}"]`) as HTMLElement;
    await view.doc.defaultView.flush(async () => button.click());
    return view.find(() => doc.querySelector(".settings-tabs"), "settings tabs");
  };
  return { view, doc, labels, settings };
}

const english = {
  menu: "Main menu",
  sections: ["Workspace", "Tools & connections"],
  groups: ["Workspace", "Bots", "Notifications & Usage"],
  items: ["Today", "Projects", "Bots", "Inbox", "Usage"],
  bottom: ["Browser", "Connections & Settings"],
  open: "Open menu",
  find: "Quick find",
  more: "More",
  settings: "Connections & Settings",
  tabs: [
    "General",
    "Organizations",
    "AI · Profiles",
    "Remote access",
    "Cloud server",
    "Add-ons",
    "Tii Overlay",
  ],
  general: ["Display & behavior", "Theme", "Desktop pet", "Records & diagnostics"],
};
const korean = {
  menu: "주 메뉴",
  sections: ["작업 공간", "도구와 연결"],
  groups: ["작업 공간", "봇", "알림과 사용량"],
  items: ["오늘", "프로젝트", "봇", "알림함", "사용량"],
  bottom: ["브라우저", "연결 및 설정"],
  open: "메뉴 열기",
  find: "빠르게 찾기",
  more: "더 보기",
  settings: "연결 및 설정",
  tabs: ["일반", "조직", "AI · 프로필", "원격 연결", "클라우드 서버", "애드온", "티이 오버레이"],
  general: ["화면 및 동작", "테마", "데스크톱 펫", "기록 및 진단"],
};

for (const [language, words] of [
  ["en", english],
  ["ko", korean],
] as const) {
  test(`the left menu and the settings shell speak the display language (${language})`, async (t) => {
    const { doc, labels, settings } = await shell(t, language);
    assert.equal(doc.querySelector("#main-navigation")?.getAttribute("aria-label"), words.menu);
    assert.deepEqual(labels(".sidebar-navigation > nav"), words.sections);
    assert.deepEqual(labels(".sidebar-nav-group"), words.groups);
    assert.deepEqual(
      labels(".sidebar-nav-group .nav-item").filter((label) => label !== null),
      words.items,
    );
    assert.deepEqual(labels(".sidebar-bottom .nav-item"), words.bottom);
    assert.ok(doc.querySelector(`.mobile-menu[aria-label="${words.open}"]`), words.open);
    assert.ok(doc.querySelector(`.nav-item[aria-label="${words.find}"]`), words.find);
    assert.ok(doc.querySelector(`.nav-item[aria-label="${words.more}"]`), words.more);
    const tabs = await settings(words.settings);
    assert.equal(doc.querySelector(".settings-panel h2")?.textContent, words.settings);
    assert.deepEqual(
      [...tabs.querySelectorAll("[role=tab]")].map((tab) => tab.textContent),
      words.tabs,
    );
    const panel = doc.querySelector(".settings-panel")?.textContent ?? "";
    for (const heading of words.general) assert.ok(panel.includes(heading), heading);
  });
}
