import assert from "node:assert/strict";
import test from "node:test";
import { mediaActions, sharePayload } from "../src/lib/media-actions.ts";
const file = {
  id: "p:/a.png",
  name: "a.png",
  kind: "image" as const,
  projectId: "p",
  path: "/a.png",
};
const attachment = {
  id: "x",
  name: "b.png",
  kind: "image" as const,
  projectId: "p",
  attachmentId: "d",
};
const web = { id: "u", name: "c.png", kind: "image" as const, url: "https://example.com/c.png" };
test("the Mac app saves a disk file to Downloads and can show it in Finder", () => {
  assert.deepEqual(mediaActions(file, { remote: false, canShare: false }), {
    download: "mac",
    reveal: true,
    share: false,
  });
});
test("an attachment has no place in Finder but still downloads", () => {
  assert.deepEqual(mediaActions(attachment, { remote: false, canShare: false }), {
    download: "mac",
    reveal: false,
    share: false,
  });
});
test("a phone downloads through the browser, never shows Finder, and shares when it can", () => {
  assert.deepEqual(mediaActions(file, { remote: true, canShare: true }), {
    download: "browser",
    reveal: false,
    share: true,
  });
});
test("a web-only item has no download button in the Mac app", () => {
  assert.equal(mediaActions(web, { remote: false, canShare: false }).download, null);
  assert.equal(mediaActions(web, { remote: true, canShare: false }).download, "browser");
});
test("sharing hands over the file the viewer already holds instead of reading its address again", async () => {
  const video = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], {
    type: "video/mp4",
  });
  const held = sharePayload("clip.mp4", "blob:tauri://localhost/1", video).files?.[0];
  assert.equal(held?.name, "clip.mp4");
  assert.equal(held?.type, "video/mp4");
  assert.equal(held?.size, 8);
  const inline = sharePayload("card.png", "data:image/png;base64,iVBORw==").files?.[0];
  assert.equal(inline?.name, "card.png");
  assert.equal(inline?.type, "image/png");
  assert.deepEqual([...new Uint8Array(await (inline as File).arrayBuffer())], [137, 80, 78, 71]);
});
test("a web address is shared as a link", () => {
  assert.deepEqual(sharePayload("c.png", "https://example.com/c.png"), {
    url: "https://example.com/c.png",
  });
});
