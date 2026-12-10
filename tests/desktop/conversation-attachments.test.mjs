import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

test("files chosen, a pasted image and a dropped file wait under the composer, a removed one is left out, and only the next message carries them to the runner", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  const w = ui.w;
  await ui.openProjects();
  await ui.click("sample-app");
  const form = await until(() => view.doc.querySelector("form.work-compose"), "composer form");
  const picker = form.querySelector('input[type="file"][aria-label="첨부 파일 선택"]');
  Object.defineProperty(picker, "files", {
    configurable: true,
    value: [
      new w.File(["alpha notes"], "notes.txt", { type: "text/plain" }),
      new w.File(["not this one"], "extra.txt", { type: "text/plain" }),
    ],
  });
  picker.dispatchEvent(new w.Event("change", { bubbles: true }));
  const chips = () =>
    [...form.querySelectorAll('[aria-label="첨부 파일"] .attachment-chip span')].map(
      (el) => el.textContent,
    );
  await until(() => chips().join("|") === "notes.txt|extra.txt", "chosen files listed");
  const paste = new w.Event("paste", { bubbles: true, cancelable: true });
  paste.clipboardData = { files: [new w.File([png], "screenshot.png", { type: "image/png" })] };
  (await ui.composer()).dispatchEvent(paste);
  await until(() => chips().includes("screenshot.png"), "pasted image listed");
  const drop = new w.Event("drop", { bubbles: true, cancelable: true });
  drop.dataTransfer = {
    files: [new w.File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" })],
    types: ["Files"],
  };
  form.dispatchEvent(drop);
  await until(() => chips().includes("data.csv"), "dropped file listed");
  await ui.click("extra.txt 첨부 제거");
  await until(() => chips().join("|") === "notes.txt|screenshot.png|data.csv", "removed file gone");

  await ui.send("Review these files");
  const first = await until(
    async () => (await runs(app)).find((row) => row.text === "Review these files"),
    "run with files",
  );
  assert.deepEqual(
    first.options.attachments.map((f) => f.name),
    ["notes.txt", "screenshot.png", "data.csv"],
  );
  await until(() => chips().length === 0, "composer cleared");
  const stored = await app.backend.invoke("media_list", { thread: first.thread });
  assert.deepEqual(stored.map((f) => f.name).sort(), ["data.csv", "notes.txt", "screenshot.png"]);
  await ui.shows("Local runner response");
  await ui.send("Thanks");
  const second = await until(
    async () => (await runs(app)).find((row) => row.text === "Thanks"),
    "next run",
  );
  assert.equal(second.options.attachments, undefined, "earlier files are not sent again");
  assert.deepEqual(problems(app), []);

  const reopened = await app.restart();
  const again = dom(reopened);
  await again.openProjects();
  await again.click("sample-app");
  await again.openSession("Review these files");
  const sent = () =>
    [...reopened.doc.querySelectorAll(".sent-attachments")].map((box) =>
      [...box.querySelectorAll(".attachment-chip span")].map((el) => el.textContent).join("|"),
    );
  await until(
    () => sent().join(" / ") === "notes.txt|screenshot.png|data.csv",
    "files stay under the message they were sent with after reopening",
  );
  assert.deepEqual(problems(app), []);
});
