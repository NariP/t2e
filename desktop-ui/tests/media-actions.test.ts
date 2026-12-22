import assert from "node:assert/strict";
import test from "node:test";
import { mediaActions } from "../src/lib/media-actions.ts";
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
