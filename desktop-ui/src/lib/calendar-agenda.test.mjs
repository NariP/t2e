import assert from "node:assert/strict";
import test from "node:test";
import { calendarAgenda, calendarTiming, seoulDay } from "./calendar-agenda.ts";

const source = {
  id: "personal",
  org: "hobby",
  service: "google-calendar",
  enabled: true,
  lastChecked: "2026-11-16T00:00:00Z",
  error: null,
};
const event = {
  id: "meeting",
  sourceId: "personal",
  service: "google-calendar",
  org: "hobby",
  timestamp: "2026-11-16T10:00:00+09:00",
  title: "회의",
  body: "10:00–11:00 · 개인",
  read: true,
  archived: false,
};
test("read events remain visible in both views; archived, disabled and foreign tag events do not", () => {
  const state = {
    sources: [source, { ...source, id: "work", org: "acme" }],
    items: [
      event,
      { ...event, id: "work-event", sourceId: "work", org: "acme" },
      { ...event, id: "hidden", archived: true },
    ],
  };
  assert.deepEqual(
    calendarAgenda(state, "hobby", "2026-11-16").events.map((n) => n.id),
    ["meeting"],
  );
  assert.equal(calendarAgenda(state, "all", "2026-11-16").events.length, 2);
  assert.equal(
    calendarAgenda({ ...state, sources: [{ ...source, enabled: false }] }, "all", "2026-11-16")
      .events.length,
    0,
  );
});
test("failed and old snapshots are not represented as current schedules, and successful cancellation removes an event", () => {
  for (const change of [{ error: "invalid_grant" }, { lastChecked: "2026-11-15T00:00:00Z" }]) {
    const result = calendarAgenda(
      { sources: [{ ...source, ...change }], items: [event] },
      "all",
      "2026-11-16",
    );
    assert.equal(result.events.length, 0);
    assert.equal(result.unavailable.length, 1);
  }
  assert.equal(
    calendarAgenda({ sources: [source], items: [] }, "all", "2026-11-16").events.length,
    0,
  );
  const manual = calendarAgenda(
    { sources: [{ ...source, lastChecked: null }], items: [event] },
    "all",
    "2026-11-16",
  );
  assert.equal(manual.events.length, 1);
  assert.equal(manual.unavailable.length, 0);
  const later = { ...event, id: "later", timestamp: "2026-11-16T15:00:00+09:00" };
  const early = { ...event, id: "early", timestamp: "2026-11-16T08:00:00+09:00" };
  assert.deepEqual(
    calendarAgenda(
      { sources: [source], items: [later, event, early] },
      "all",
      "2026-11-16",
    ).events.map((n) => n.id),
    ["early", "meeting", "later"],
  );
});
test("Seoul midnight and overlapping multi-day events use snapshot date rather than event start day", () => {
  assert.equal(seoulDay("2026-11-15T15:00:00Z"), "2026-11-16");
  assert.equal(
    calendarAgenda(
      { sources: [source], items: [{ ...event, timestamp: "2026-11-15T23:00:00+09:00" }] },
      "all",
      "2026-11-16",
    ).events.length,
    1,
  );
  assert.equal(calendarTiming(event), "10:00–11:00");
});
test("the same Google event under two account tags appears once globally and remains accessible under each tag", () => {
  const state = {
    sources: [source, { ...source, id: "globex", org: "globex" }],
    items: [
      { ...event, url: "https://calendar.google.com/event?eid=same" },
      {
        ...event,
        id: "mirror",
        sourceId: "globex",
        org: "globex",
        url: "https://calendar.google.com/event?eid=same",
      },
    ],
  };
  assert.equal(calendarAgenda(state, "all", "2026-11-16").events.length, 1);
  assert.equal(calendarAgenda(state, "hobby", "2026-11-16").events.length, 1);
  assert.equal(calendarAgenda(state, "globex", "2026-11-16").events[0].org, "globex");
});
