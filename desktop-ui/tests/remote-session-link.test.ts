import assert from "node:assert/strict";
import test from "node:test";
import {
  linkedSession,
  remoteTarget,
  sessionLink,
  startTarget,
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
