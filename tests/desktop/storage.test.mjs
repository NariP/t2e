import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { link, mkdir, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";
import { ledger } from "./conversation-helpers.mjs";

const STORAGE_REQUEST =
  "저장 공간을 유형별로 확인해 줘. 정리할 항목을 고르면 미리보기 카드로 보여 주고, 내가 카드에서 승인하기 전에는 아무것도 지우지 마.";
const REVIEW_AGAIN = "정리할 저장 공간 항목을 다시 확인해서 새 미리보기 카드로 보여 줘.";

async function seed(root, files) {
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, "managed", path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, typeof body === "string" ? body : JSON.stringify(body));
  }
}
const managed = (root, path) => existsSync(join(root, "managed", path));
const calls = (app, command) => app.backend.calls.filter((c) => c.command === command);
const typeInto = (view, el, value) => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
  setter.call(el, value);
  el.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
};
const composer = (view) =>
  view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
    "today composer",
  );
async function ask(view, text) {
  typeInto(view, await composer(view), text);
  await view.click("요청 보내기");
}
const cards = (view) => [...view.doc.querySelectorAll('[aria-label="저장 공간 정리"]')];
const ready = (view, index) =>
  view.find(
    () => {
      const card = cards(view)[index];
      return card?.querySelector('[aria-label="정리할 항목"]') ? card : null;
    },
    `storage card ${index + 1}`,
  );
const button = (card, name) =>
  [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === name);

test("/storage asks the agent in this conversation, the card lists only the chosen cache without busy files and Clean up removes just those once while outputs and sessions stay", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  await seed(app.root, {
    "cache/old.bin": "x".repeat(100),
    "cache/keep.bin": "y".repeat(40),
    "temp/render.tmp": "t".repeat(30),
    "media/final.mp4": "m".repeat(500),
    "sessions/kept.json": { archived: true, attachments: [] },
  });
  await writeFile(join(app.root, "busy-hold"), "b".repeat(70));
  await link(join(app.root, "busy-hold"), join(app.root, "managed/cache/busy.bin"));
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      [STORAGE_REQUEST]: [
        { action: "storage", args: { action: "report" } },
        { action: "storage", args: { action: "preview", selected: ["cache/old.bin"] } },
      ],
      "keep.bin도 정리해 줘": [
        { action: "storage", args: { action: "preview", selected: ["cache/keep.bin"] } },
      ],
    }),
  );
  const { view } = app;
  const box = await composer(view);
  typeInto(view, box, "/storage");
  box.dispatchEvent(
    new view.doc.defaultView.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    }),
  );
  const card = await ready(view, 0);
  const runs = await ledger(app, "fixture-run-calls.jsonl");
  assert.deepEqual(
    runs.map((r) => r.text),
    [STORAGE_REQUEST],
    "/storage sends one storage request to the runner",
  );
  const listed = card.querySelector('[aria-label="정리할 항목"]').textContent;
  assert.match(listed, /old\.bin/);
  assert.match(listed, /100 B/);
  for (const other of ["keep.bin", "busy.bin", "render.tmp", "final.mp4", "kept.json"])
    assert.doesNotMatch(card.textContent, new RegExp(other.replace(".", "\\.")));
  assert.match(card.textContent, /15분/);
  assert.ok(managed(app.root, "cache/old.bin"), "showing the card deletes nothing");

  const clean = button(card, "정리");
  clean.click();
  clean.click();
  await view.find(() => card.textContent.includes("정리했어요"), "cleanup done");
  assert.equal(calls(app, "storage_clean_reviewed").length, 1, "the card cleans once");
  assert.ok(!button(card, "정리"));
  assert.equal(managed(app.root, "cache/old.bin"), false);
  for (const kept of [
    "cache/keep.bin",
    "cache/busy.bin",
    "temp/render.tmp",
    "media/final.mp4",
    "sessions/kept.json",
  ])
    assert.ok(managed(app.root, kept), `${kept} stays`);

  await ask(view, "keep.bin도 정리해 줘");
  const second = await ready(view, 1);
  assert.match(second.textContent, /keep\.bin/);
  await writeFile(join(app.root, "managed/cache/keep.bin"), "z".repeat(41));
  button(second, "정리").click();
  const alert = await view.find(() => second.querySelector('[role="alert"]'), "changed error");
  assert.equal(
    alert.textContent,
    "정리하지 못했어요. 그사이 파일이 바뀌었어요. 정리할 항목을 다시 확인해 주세요.",
  );
  assert.ok(managed(app.root, "cache/keep.bin"), "a changed file is not removed");
  button(second, "다시 확인하기").click();
  await view.find(
    async () => (await ledger(app, "fixture-run-calls.jsonl")).some((r) => r.text === REVIEW_AGAIN),
    "review again request reaches the runner",
  );
  assert.ok(!button(second, "다시 확인하기"), "asked once");

  const reopened = await app.restart();
  const used = await reopened.find(
    () => cards(reopened)[0]?.querySelector('[role="alert"]'),
    "used card after reopening",
  );
  assert.equal(
    used.textContent,
    "정리 내용을 불러오지 못했어요. 이미 정리했거나 확인한 지 15분이 지났어요. 정리할 항목을 다시 확인해 주세요.",
  );
  assert.ok(!button(cards(reopened)[0], "정리"));
  assert.ok(managed(app.root, "cache/keep.bin"));
});

test("cleaning one archived session shows its dedicated attachment before running and keeps the attachment another session shares", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  await seed(app.root, {
    "sessions/trip.json": { archived: true, attachments: ["shared.png", "own.png"] },
    "sessions/notes.json": { archived: true, attachments: ["shared.png"] },
    "attachments/shared.png": "s".repeat(64),
    "attachments/own.png": "o".repeat(32),
  });
  await mkdir(join(app.root, "folders/site"), { recursive: true });
  await writeFile(join(app.root, "folders/site/README.md"), "project file\n");
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "trip 세션만 정리해 줘": [
        { action: "storage", args: { action: "preview", selected: ["sessions/trip.json"] } },
      ],
    }),
  );
  const { view } = app;
  await ask(view, "trip 세션만 정리해 줘");
  const card = await ready(view, 0);
  const listed = card.querySelector('[aria-label="정리할 항목"]').textContent;
  assert.match(listed, /trip\.json/);
  const along = card.querySelector('[aria-label="함께 정리되는 전용 첨부"]');
  assert.ok(along, "dedicated attachments are shown before cleaning");
  assert.match(along.textContent, /own\.png/);
  assert.doesNotMatch(card.textContent, /shared\.png|notes\.json/);
  button(card, "정리").click();
  await view.find(() => card.textContent.includes("정리했어요"), "cleanup done");
  assert.equal(managed(app.root, "sessions/trip.json"), false);
  assert.equal(managed(app.root, "attachments/own.png"), false);
  assert.ok(managed(app.root, "sessions/notes.json"));
  assert.ok(managed(app.root, "attachments/shared.png"), "the shared attachment still opens");
  assert.ok(existsSync(join(app.root, "folders/site/README.md")), "project files stay");
});

test("an answer block holding anything but a ticket stays plain code and calls nothing", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "블록 보여 줘":
        'Here it is\n```t2e-storage\n{"ticket":"t-1","selected":["cache/old.bin"]}\n```',
    }),
  );
  const { view } = app;
  await ask(view, "블록 보여 줘");
  const code = await view.find(
    () => [...view.doc.querySelectorAll("pre")].find((p) => p.textContent.includes('"selected"')),
    "plain code block",
  );
  assert.match(code.textContent, /"ticket":"t-1"/);
  assert.equal(cards(view).length, 0);
  assert.equal(calls(app, "storage_review").length, 0);
});

test("Today shows the storage notice once when idle cache and temp reach 2 GB, again only after dropping below and reaching it anew, and closing it deletes nothing", async (t) => {
  let opened = 0;
  const answers = [];
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    commands: {
      storage_notice: async (_args, forward) => {
        const run = opened;
        const found = await forward();
        answers.push({ run, found });
        return found;
      },
    },
  });
  const reopen = () => {
    opened++;
    return app.restart();
  };
  const file = (path) => join(app.root, "managed", path);
  const sized = async (path, bytes) => {
    await mkdir(join(file(path), ".."), { recursive: true });
    await writeFile(file(path), "");
    await truncate(file(path), bytes);
  };
  await sized("media/final.mp4", 2_100_000_000);
  await sized("cache/blob.bin", 1_999_999_999);
  const notice = (view) => view.doc.querySelector('[aria-label="저장 공간 안내"]');
  const checked = async (view) => {
    const answer = await view.find(() => answers.find((a) => a.run === opened), "notice checked");
    assert.equal(answer.found, null, "the check finds nothing to tell");
    return notice(view);
  };
  let view = await reopen();
  assert.ok(!(await checked(view)), "1,999,999,999 bytes shows nothing");

  await sized("temp/one.tmp", 1);
  view = await reopen();
  const shown = await view.find(() => notice(view), "notice at 2 GB");
  assert.match(shown.textContent, /2\.0 GB/);
  button(shown, "대화로 정리하기").click();
  await view.find(
    async () => (await composer(view)).value.includes("저장 공간"),
    "cleanup request in the composer",
  );
  assert.ok(!notice(view));
  assert.equal(calls(app, "start_assistant").length, 0, "the notice only fills the composer");

  view = await reopen();
  assert.ok(!(await checked(view)), "the same state does not show it again");

  await rm(file("temp/one.tmp"));
  view = await reopen();
  assert.ok(!(await checked(view)));

  await sized("temp/one.tmp", 1);
  view = await reopen();
  const again = await view.find(() => notice(view), "notice after reaching 2 GB anew");
  button(again, "닫기").click();
  await view.find(() => !notice(view), "notice closed");
  for (const path of ["media/final.mp4", "cache/blob.bin", "temp/one.tmp"])
    assert.ok(existsSync(file(path)), `${path} stays`);
});
