import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../support/ui.mjs";

const presentation = (extra = {}) => ({
  title: "웹페이지 이동",
  reason: "실행 전에 승인을 받도록 설정돼 있어요.",
  targets: [{ label: "사이트", value: "shop.test" }],
  blocks: [],
  expanded: false,
  description: "장바구니 합계를 확인하려고 결제 페이지로 이동해요",
  task: "장바구니 합계 확인",
  ...extra,
});

async function card(t, value) {
  const view = await renderComponent(t, {
    component: `<ApprovalCard approval={${JSON.stringify(value)}} onAnswer={async (allow, answers) => { window.answers.push({ allow, answers }); }} />`,
    setup: `import { ApprovalCard } from "./components/approval-card"; window.answers = [];`,
  });
  return { ...view, answers: () => JSON.parse(JSON.stringify(view.doc.defaultView.answers)) };
}

const approval = (extra) => ({
  id: "a1",
  kind: "approval",
  title: "T2E browser_control",
  details: "",
  presentation: presentation(extra),
});

test("a groupable card offers a run-wide allow with its scope next to this-time-only", async (t) => {
  const view = await card(t, approval({ runGrant: "shop.test 탭에서 웹페이지 이동" }));
  const body = view.doc.body.textContent;
  assert.match(body, /작업\s*장바구니 합계 확인/);
  assert.match(body, /하는 일\s*장바구니 합계를 확인하려고/);
  assert.match(body, /shop\.test 탭에서 웹페이지 이동/);
  const once = view.screen.getByRole("button", { name: "이번만 허용" });
  const run = view.screen.getByRole("button", { name: "이 작업 동안 허용" });
  assert.ok(once && run);
  await view.user.click(run);
  assert.deepEqual(view.answers(), [{ allow: true, answers: { grant: "approve_run" } }]);
});

test("this-time-only still answers without a grant", async (t) => {
  const view = await card(t, approval({ runGrant: "읽기 명령" }));
  await view.user.click(view.screen.getByRole("button", { name: "이번만 허용" }));
  assert.deepEqual(view.answers(), [{ allow: true, answers: {} }]);
});

test("cards that must ask every time have no run-wide allow", async (t) => {
  const view = await card(t, approval({ task: undefined }));
  assert.ok(!view.screen.queryByRole("button", { name: "이 작업 동안 허용" }));
  assert.ok(!view.doc.querySelector(".approval-task"));
});
