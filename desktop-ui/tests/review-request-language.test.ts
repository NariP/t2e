import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const english = "Review the current changes for bugs, regression risks and missing tests.";
const korean = "현재 변경 사항에서 버그, 회귀 위험, 테스트 누락을 검토해 주세요.";

async function panel(t: TestContext, language: "en" | "ko") {
  const view = await renderComponent(t, {
    setup: `import { ReviewPanel } from "./components/review-panel";
      import { setDisplayLanguage } from "./lib/error-text";
      window.setLanguage = setDisplayLanguage;`,
    component: '<ReviewPanel org="personal" onProject={() => {}} />',
    invoke: async () => null,
    language,
  });
  const w = view.doc.defaultView;
  const request = () => view.doc.querySelector("textarea") as HTMLTextAreaElement;
  const show = (next: "en" | "ko") => w.flush(async () => w.setLanguage(next));
  return { ...view, request, show };
}

test("the review request starts with the default text in the display language", async (t) => {
  assert.equal((await panel(t, "en")).request().value, english);
  assert.equal((await panel(t, "ko")).request().value, korean);
});

test("an untouched review request follows a language change and an edited one stays", async (t) => {
  const view = await panel(t, "ko");
  await view.show("en");
  assert.equal(view.request().value, english);
  await view.user.clear(view.request());
  await view.user.type(view.request(), "Only look at the migration.");
  await view.show("ko");
  assert.equal(view.request().value, "Only look at the migration.");
});
