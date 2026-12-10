import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./app.mjs";

test("Today opens without the record shortcuts or an inbox link and T2E speaks with the app character above its line", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const view = app.view;
  const message = await view.find(() => view.doc.querySelector(".t2e-message"), "T2E greeting");
  assert.equal(view.doc.querySelector('[aria-label="오늘 기록 바로가기"]'), null);
  assert.ok(
    ![...view.doc.querySelectorAll("button")].some((b) => b.textContent.trim() === "알림함 보기"),
  );
  const name = message.querySelector("strong");
  assert.equal(name?.textContent.trim(), "T2E");
  assert.equal(name?.querySelector("img")?.getAttribute("src"), "/brand/t2e-face-64.webp");
  assert.equal(name?.nextElementSibling?.tagName, "P");
  assert.ok(!view.doc.body.innerHTML.includes("momo-face"));
});
