import assert from "node:assert/strict";
import test from "node:test";
import { type SubmittedMark, hasSubmittedMessage } from "../src/lib/submitted-message.ts";
import type { Session } from "../src/lib/workspace.ts";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "s-1",
    projectId: "p-1",
    provider: "claude",
    title: "Chat",
    remoteId: null,
    status: "idle",
    archived: false,
    reviewOnly: false,
    model: null,
    effort: null,
    settingsHistory: [],
    messages: [],
    activities: [],
    approvals: [],
    error: null,
    updatedAt: "",
    context: "",
    usage: null,
    ...overrides,
  };
}

function mark(overrides: Partial<SubmittedMark> = {}): SubmittedMark {
  return {
    clientMessageId: "req-1",
    text: "Hello",
    files: [],
    sessionId: "s-1",
    seen: [],
    ...overrides,
  };
}

test("hasSubmittedMessage matches stored messages and queued followups by request id", () => {
  const stored = session({
    messages: [{ id: "10", role: "user", text: "Normalized", request: "req-1" }],
  });
  assert.equal(hasSubmittedMessage([stored], mark({ seen: ["message:10"] })), true);

  const queued = session({
    followUps: [
      {
        message: { id: "20", role: "user", text: "Queued", request: "req-1" },
        immediate: false,
        state: "pending",
      },
    ],
  });
  assert.equal(hasSubmittedMessage([queued], mark({ seen: ["queue:20"] })), true);
});

test("hasSubmittedMessage ignores messages carrying a different request id and supports legacy fallbacks", () => {
  const differentRequest = session({
    messages: [{ id: "11", role: "user", text: "Hello", request: "other-req" }],
    followUps: [
      {
        message: { id: "21", role: "user", text: "Hello", request: "other-req-2" },
        immediate: false,
        state: "pending",
      },
    ],
  });
  assert.equal(hasSubmittedMessage([differentRequest], mark()), false);

  const legacyRemote = session({
    messages: [{ id: "remote-req-1", role: "user", text: "Hello" }],
  });
  assert.equal(hasSubmittedMessage([legacyRemote], mark()), true);

  const legacyFallback = session({
    messages: [{ id: "12", role: "user", text: "Hello" }],
  });
  assert.equal(hasSubmittedMessage([legacyFallback], mark()), true);
});
