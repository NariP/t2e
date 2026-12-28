import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationMedia,
  linkedMedia,
  mediaReference,
  uniqueMedia,
  writtenMedia,
} from "../src/lib/creative-media.ts";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
import type { Workspace } from "../src/lib/workspace.ts";
test("media references reject executable, credentialed and ambiguous URLs", () => {
  for (const u of [
    "javascript:alert(1)",
    "file://server/x.png",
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
  const items = conversationMedia(data, textFor("ko"));
  assert.equal(items.length, 4);
  assert.equal(items.filter((i) => i.source === "채팅 첨부").length, 1);
  assert.equal(items.filter((i) => i.path === "/project/out.png").length, 2);
  assert.equal(uniqueMedia([...items, { ...items[0], id: "different" }]).length, 4);
});
test("files a bot wrote are recognized from file links and listed once under the answer", () => {
  const folder = "/profile/agent home/thread/cuts";
  const file = (name: string) => `file://${encodeURI(folder)}/${name}`;
  assert.equal(mediaReference(file("a%23b.mp4"), "b", "clip")?.path, `${folder}/a#b.mp4`);
  assert.equal(mediaReference(file("notes.md"), "b", "notes"), null);
  const text = [
    `![still](${file("still.png")}) [still again](${file("still.png")})`,
    `[clip](${file("clip.mp4")}) [the same clip](${file("clip.mp4")}) [voice](${file("mix.wav")})`,
    `[page](https://example.com/out.mp4) \`[code](${file("code.png")})\``,
    `\`\`\`md\n[block](${file("block.png")})`,
  ].join("\n\n");
  assert.deepEqual(linkedMedia(text, "b", "thread"), [
    {
      id: `b:${folder}/clip.mp4`,
      projectId: "b",
      sessionId: "thread",
      path: `${folder}/clip.mp4`,
      name: "clip",
      kind: "video",
    },
  ]);
});

test("a media path written as code opens as media and joins the thumbnails once", () => {
  const sheet = writtenMedia("film/out/sheet.png", "b", "thread");
  assert.deepEqual(sheet, {
    id: "b:film/out/sheet.png",
    projectId: "b",
    sessionId: "thread",
    path: "film/out/sheet.png",
    name: "sheet.png",
    kind: "image",
    mentioned: true,
  });
  assert.equal(writtenMedia("/work/my film/cut.mp4", "b", "thread")?.kind, "video");
  for (const text of ["src/main.ts", "src/main.ts:12", "sheet.png", "../x/sheet.png", ""])
    assert.equal(writtenMedia(text, "b", "thread"), null, text);
  const text = [
    "Saved `film/out/sheet.png` and `film/out/cut.mp4`, again `film/out/sheet.png`.",
    "[cut](file:///work/film/out/cut.mp4) from `src/main.ts`",
    "```sh\nopen `film/out/hidden.png`\n```",
  ].join("\n\n");
  assert.deepEqual(
    linkedMedia(text, "b", "thread").map((item) => [item.path, !!item.mentioned]),
    [
      ["/work/film/out/cut.mp4", false],
      ["film/out/sheet.png", true],
    ],
  );
});

test("where a piece of media came from", () => {
  const run = (t: Text) =>
    conversationMedia(
      {
        projects: [{ id: "p", org: "acme" }],
        sessions: [
          {
            id: "s",
            projectId: "p",
            title: "Chat",
            messages: [
              {
                role: "user",
                text: "",
                attachments: [{ id: "a", name: "a.png", mime: "image/png" }],
              },
              { role: "assistant", text: "![cut](/work/cut.mp4)" },
            ],
          },
        ],
      } as unknown as Workspace,
      t,
    ).map((item) => item.source);
  assert.deepEqual(run(textFor("ko")), ["대화에서 공유", "채팅 첨부"]);
  assert.deepEqual(run(textFor("en")), ["Shared in a chat", "Chat attachment"]);
});

test("the name of an unnamed piece of media", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const run = () => mediaReference("https://example.com/x.png", "p", "")?.name;
  setDisplayLanguage("ko");
  assert.deepEqual(run(), "결과물");
  setDisplayLanguage("en");
  assert.deepEqual(run(), "Output");
});
