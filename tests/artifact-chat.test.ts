import assert from "node:assert/strict";
import { test } from "node:test";
import {
  matchingArtifacts,
  matchingReadActions,
  parseArtifactMessage,
  template,
} from "../desktop-ui/src/features/artifacts/author.ts";

test("read requests match registered actions of the current organization only", () => {
  const product = parseArtifactMessage("connect API https://catalog.example.invalid/products");
  if (product?.type !== "draft") throw Error("Expected proposal");
  const a = { owner: "work", id: "a", bundle: product.bundle };
  const b = { ...a, owner: "personal", id: "b" };
  const command = parseArtifactMessage("상품 목록 보여줘");
  assert.equal(command?.type, "read");
  if (command?.type !== "read") throw Error("Expected lookup");
  assert.deepEqual(
    matchingReadActions([a, b], command.subject, "work").map((c) => [c.item.id, c.action.id]),
    [["a", "list"]],
  );
  assert.deepEqual(matchingReadActions([a], "products", "personal"), []);
  const changed = structuredClone(a);
  const write = changed.bundle.manifest.actions?.[0];
  assert.ok(write);
  write.operation = "delete";
  assert.deepEqual(matchingReadActions([changed], command.subject, "work"), []);
});

test("a connector proposal has a visible endpoint and never guesses credentials", () => {
  const intent = parseArtifactMessage("이 API 연결해줘 https://shop.example.invalid/products");
  assert.equal(intent?.type, "draft");
  if (intent?.type !== "draft") throw Error("Expected draft");
  assert.deepEqual(intent.bundle.manifest.actions, [
    { id: "list", title: "List products", operation: "read", path: "/products" },
  ]);
  assert.equal(intent.bundle.manifest.baseUrl, "https://shop.example.invalid");
  assert.equal(
    parseArtifactMessage("connect API https://secret:fixture@example.invalid/products")?.type,
    "error",
  );
});

test("creates editable workflow, script and panel add-on drafts in chat", () => {
  const cases = [
    ["워크플로 만들어줘: 주간 보고 | 건수 집계 | 합계 표시", "workflow"],
    ["Create script: Count | Check files", "script"],
    [
      "애드온 만들어줘: 보고서 | 사이드패널 탭에 목록을 보여주고 헤더 메뉴에서 여는 애드온",
      "addon",
    ],
  ];
  for (const [message, kind] of cases) {
    const r = parseArtifactMessage(message);
    assert.equal(r?.type, "draft");
    if (r?.type === "draft") assert.equal(r.bundle.manifest.kind, kind);
  }
  const headless = template("addon", "Listener", "화면 없이 동작해");
  assert.deepEqual(headless.manifest.panels, []);
  assert.equal(parseArtifactMessage("일반 대화"), null);
});

test("unqualified lookup prefers owning organization, then requests choice for ambiguity", () => {
  const rows = [
    { id: "a", owner: "personal", bundle: template("workflow", "Report") },
    { id: "b", owner: "work", bundle: template("workflow", "Report") },
  ];
  assert.deepEqual(
    matchingArtifacts(rows, "report", "work").map((x) => x.id),
    ["b"],
  );
  assert.equal(matchingArtifacts([...rows, { ...rows[1], id: "c" }], "report", "work").length, 2);
  assert.equal(matchingArtifacts(rows, "other", "work").length, 0);
});

test("Calendar proposals, scheduled dates and chat actions target the configured connector", () => {
  const calendar = parseArtifactMessage("구글 캘린더 연결해줘");
  assert.equal(calendar?.type, "draft");
  if (calendar?.type !== "draft") throw Error("Expected Calendar proposal");
  assert.equal(calendar.bundle.manifest.requiresAuth, true);
  assert.deepEqual(
    calendar.bundle.manifest.actions?.map((a) => a.id),
    ["today", "list", "get", "create", "update", "delete"],
  );
  const today = parseArtifactMessage("오늘 일정 보여줘");
  assert.equal(today?.type, "calendarToday");
});
