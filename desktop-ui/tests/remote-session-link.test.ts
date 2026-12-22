import assert from "node:assert/strict";
import test from "node:test";
import {
  AWAY_LIMIT_MS,
  buildSignature,
  conversationSearch,
  linkedSession,
  remoteTarget,
  sessionLink,
  startTarget,
  todayTarget,
  wasAway,
  withoutConversation,
} from "../src/lib/remote-session-link.ts";
import type { Session, Workspace } from "../src/lib/workspace.ts";

test("links use T2E session IDs and reopen the specified conversation within the device scope", () => {
  const session = {
    id: "conversation-two",
    projectId: "today",
    remoteId: "engine-id",
    title: "오늘 대화",
  } as Session;
  const visible = {
    projects: [{ id: "today" }, { id: "project" }],
    sessions: [{ ...session, id: "conversation-one" }, session],
  } as Workspace;
  const url = new URL(sessionLink("https://machine.example/remote", "today", session.id));
  const target = remoteTarget(url.search)!;
  assert.equal(linkedSession(visible, target), session);
  assert.equal(linkedSession(visible, { ...target, project: "project" }), undefined);
  assert.equal(linkedSession({ ...visible, projects: [] }, target), undefined);
  const chat = { ...session, kind: "bot-chat" as const };
  assert.equal(linkedSession({ projects: [], sessions: [chat] }, target), chat);
  assert.equal(linkedSession(visible, remoteTarget("?session=")!), undefined);
  assert.equal(remoteTarget("?project=today&preview=1"), null);
});

test("the phone starts in Today unless a project is requested or Today is not shared", () => {
  const at = (id: string, projectId: string, updatedAt: string, more: Partial<Session> = {}) =>
    ({ id, projectId, updatedAt, ...more }) as Session;
  const work = at("work", "project", "2026-01-03");
  const todayChat = at("today-chat", "today", "2026-01-01");
  const shared = {
    projects: [{ id: "today", assistant: true }, { id: "project" }],
    sessions: [
      work,
      todayChat,
      at("today-old", "today", "2025-12-01"),
      at("today-archived", "today", "2026-01-05", { archived: true }),
      at("today-bot", "today", "2026-01-06", { kind: "bot-chat" }),
    ],
  } as Workspace;
  const remembered = { project: "project", session: "work" };
  assert.deepEqual(startTarget(shared, null, remembered), {
    projectId: "today",
    session: todayChat,
  });
  assert.deepEqual(startTarget(shared, "project", remembered), {
    projectId: "project",
    session: work,
  });
  const empty = { projects: shared.projects, sessions: [work] } as Workspace;
  assert.deepEqual(startTarget(empty, null, null), { projectId: "today", session: undefined });
  const partial = {
    projects: [{ id: "project" }, { id: "other" }],
    sessions: [work, at("newer", "other", "2026-01-04")],
  } as Workspace;
  assert.equal(startTarget(partial, null, remembered).session, work);
  assert.equal(startTarget(partial, null, null).session?.id, "newer");
  assert.deepEqual(
    startTarget({ projects: [{ id: "other" }], sessions: [] } as Workspace, null, null),
    {
      projectId: "other",
      session: undefined,
    },
  );
});

test("the phone returns to the conversation it just left and to Today after a long absence", () => {
  const at = (id: string, projectId: string, updatedAt: string, more: Partial<Session> = {}) =>
    ({ id, projectId, updatedAt, ...more }) as Session;
  const work = at("work", "project", "2026-01-03");
  const todayChat = at("today-chat", "today", "2026-01-01");
  const shared = {
    projects: [{ id: "today", assistant: true }, { id: "project" }],
    sessions: [work, todayChat],
  } as Workspace;
  const remembered = { project: "project", session: "work" };
  assert.equal(startTarget(shared, null, remembered, true).session, work);
  assert.equal(startTarget(shared, null, remembered, false).session, todayChat);
  assert.equal(startTarget(shared, null, null, true).session, todayChat);
  const archived = { ...shared, sessions: [{ ...work, archived: true }, todayChat] } as Workspace;
  assert.equal(startTarget(archived, null, remembered, true).session, todayChat);
  assert.equal(
    startTarget(shared, "project", { project: "today", session: "today-chat" }, true).session,
    work,
  );

  assert.deepEqual(todayTarget(shared), { projectId: "today", session: todayChat });
  assert.equal(todayTarget({ projects: [{ id: "project" }], sessions: [work] } as Workspace), null);

  const now = 1_800_000_000_000;
  assert.equal(wasAway(null, now), true);
  assert.equal(wasAway(now - AWAY_LIMIT_MS, now), false);
  assert.equal(wasAway(now - AWAY_LIMIT_MS - 1, now), true);
  assert.equal(wasAway(now + 5_000, now), false);
});

test("the phone's own address never names a conversation, so a reload is not read as a shared link", () => {
  assert.equal(
    withoutConversation("https://machine.example/remote?project=p1&session=s1&preview=7"),
    "https://machine.example/remote?preview=7",
  );
  assert.equal(
    withoutConversation("https://machine.example/remote?project=p1"),
    "https://machine.example/remote",
  );
  assert.equal(withoutConversation("https://machine.example/remote?preview=7"), null);
  assert.equal(withoutConversation("https://machine.example/remote"), null);
  assert.deepEqual(remoteTarget(conversationSearch("p 1", "s&1")), {
    project: "p 1",
    session: "s&1",
  });
});

test("an open phone page can tell that the Mac now serves a different build", () => {
  const page = (...sources: string[]) =>
    `<!doctype html><html><head><link rel="stylesheet" href="/assets/index-aaaa.css">${sources
      .map((src) => `<script type="module" crossorigin src="${src}"></script>`)
      .join("")}</head><body><div id="root"></div></body></html>`;
  const loaded = buildSignature(page("/assets/shared-1a2b.js", "/assets/main-3c4d.js"));
  assert.equal(loaded, "/assets/shared-1a2b.js\n/assets/main-3c4d.js");
  assert.equal(buildSignature(page("/assets/shared-1a2b.js", "/assets/main-3c4d.js")), loaded);
  assert.notEqual(buildSignature(page("/assets/shared-1a2b.js", "/assets/main-9z8y.js")), loaded);
  assert.equal(
    buildSignature(
      '<script src="/legacy.js"></script><script src="/main.js" type="module"></script>',
    ),
    "/main.js",
  );
  assert.equal(buildSignature("<html><body>Open T2E on your Mac</body></html>"), null);
  assert.equal(buildSignature(""), null);
});
