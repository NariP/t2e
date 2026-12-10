import assert from "node:assert/strict";
import test from "node:test";
import { conversationMedia, mediaReference, uniqueMedia } from "../src/lib/creative-media.ts";
import type { Workspace } from "../src/lib/workspace.ts";
test("media references reject executable, credentialed and ambiguous URLs", () => {
  for (const u of [
    "javascript:alert(1)",
    "file:///tmp/x.png",
    "//example.com/x.png",
    "https://u:p@example.com/x.png",
    "data:image/svg+xml,<svg>",
  ])
    assert.equal(mediaReference(u, "p", "x", "image"), null);
  assert.equal(mediaReference("/project/a%20b.mp4", "p", "clip")?.path, "/project/a b.mp4");
  assert.equal(mediaReference("https://example.com/x.webm?token=abc", "p", "clip")?.kind, "video");
  assert.equal(
    mediaReference("https://example.com/no-extension", "p", "image", "image")?.kind,
    "image",
  );
  assert.equal(mediaReference("https://example.com/page", "p", "page"), null);
});
test("conversation collection distinguishes reference attachments and shared results, deduplicates and isolates project identities", () => {
  const data = {
    projects: [
      { id: "p", org: "hobby" },
      { id: "q", org: "globex" },
    ],
    sessions: [
      {
        projectId: "p",
        title: "first",
        messages: [
          {
            role: "user",
            text: "[not a result](https://example.com/no.mp4)",
            attachments: [{ id: "a", name: "ref.png", mime: "image/png" }],
          },
          {
            role: "assistant",
            text: "![result](/project/out.png) [clip](https://example.com/out.mp4) ```md\n![code](https://example.com/ignore.png)\n```",
          },
        ],
      },
      {
        projectId: "p",
        title: "second",
        messages: [{ role: "assistant", text: "![result](/project/out.png)" }],
      },
      {
        projectId: "q",
        title: "third",
        messages: [{ role: "assistant", text: "![result](/project/out.png)" }],
      },
      {
        projectId: "disconnected",
        messages: [{ role: "assistant", text: "![result](/project/hidden.png)" }],
      },
    ],
  } as unknown as Workspace;
  const items = conversationMedia(data);
  assert.equal(items.length, 4);
  assert.equal(items.filter((i) => i.source === "채팅 첨부").length, 1);
  assert.equal(items.filter((i) => i.path === "/project/out.png").length, 2);
  assert.equal(uniqueMedia([...items, { ...items[0], id: "different" }]).length, 4);
});
