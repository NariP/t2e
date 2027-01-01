import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attachmentFolders,
  attachmentText,
  codexImages,
} from "../../integrations/agent-bridge/attachments.ts";
import { geminiArgs } from "../../integrations/agent-bridge/gemini.ts";

const image = { name: "shot.png", path: "/files/a1/shot.png", mime: "image/png" };
const notes = { name: "notes.pdf", path: "/files/b2/notes.pdf", mime: "application/pdf" };
const listed = (file) => JSON.stringify({ name: file.name, path: file.path });

test("a runner that takes images as their own input lists only the other files as text", () => {
  const text = attachmentText("Look", [image, notes], "sent-separately");
  assert.ok(text.includes(listed(notes)));
  assert.ok(!text.includes(image.path));
  assert.deepEqual(codexImages([image, notes]), [{ type: "localImage", path: image.path }]);
  assert.equal(attachmentText("Look", [image], "sent-separately"), "Look");
});

test("a runner that takes only text gets every attachment by path and is told to open the images", () => {
  const text = attachmentText("Look", [image, notes], "listed-by-path");
  assert.ok(text.startsWith("Look\n\n"));
  assert.ok(text.includes(listed(image)) && text.includes(listed(notes)));
  assert.match(text, /Open each image file listed here before you answer about it\./);
  assert.doesNotMatch(attachmentText("Look", [notes], "listed-by-path"), /Open each image/);
  assert.equal(attachmentText("Look", [], "listed-by-path"), "Look");
});

test("gemini may read the folders its attachments are in", () => {
  assert.deepEqual(
    attachmentFolders([image, notes, { ...image, name: "b.png", path: "/files/a1/b.png" }]),
    ["/files/a1", "/files/b2"],
  );
  const args = geminiArgs({ workDirs: ["/bot", "/files/a1"] }, "hi", {
    folders: ["/files/a1", "/files/b2"],
  });
  const added = args.flatMap((arg, index) => (arg === "--add-dir" ? [args[index + 1]] : []));
  assert.deepEqual(added, ["/bot", "/files/a1", "/files/b2"]);
});
