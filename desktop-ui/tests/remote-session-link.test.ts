import assert from "node:assert/strict";
import test from "node:test";
import { linkedSession, remoteTarget, sessionLink } from "../src/lib/remote-session-link.ts";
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
