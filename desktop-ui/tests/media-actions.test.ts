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
test("download, Finder and share follow where the item lives and which device shows it", () => {
  const mac = { remote: false, canShare: false };
  const cases = [
    {
      name: "the Mac app saves a disk file to Downloads and can show it in Finder",
      item: file,
      host: mac,
      actions: { download: "mac", reveal: true, share: false },
    },
    {
      name: "an attachment has no place in Finder but still downloads",
      item: attachment,
      host: mac,
      actions: { download: "mac", reveal: false, share: false },
    },
    {
      name: "a phone downloads through the browser, never shows Finder, and shares when it can",
      item: file,
      host: { remote: true, canShare: true },
      actions: { download: "browser", reveal: false, share: true },
    },
    {
      name: "a web-only item has no download button in the Mac app",
      item: web,
      host: mac,
      actions: { download: null, reveal: false, share: false },
    },
    {
      name: "a web-only item downloads through the browser on a phone",
      item: web,
      host: { remote: true, canShare: false },
      actions: { download: "browser", reveal: false, share: false },
    },
  ];
  for (const { name, item, host, actions } of cases)
    assert.deepEqual(mediaActions(item, host), actions, name);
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
