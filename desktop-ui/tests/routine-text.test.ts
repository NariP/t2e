import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Text } from "../src/features/organizations/language.ts";
import { afterText, routineRun, scheduleText, whenBusyOptions } from "../src/lib/routine-text.ts";

const en: Text = (text) => text;
const ko: Text = (_en, text) => text;
const internal = /[a-z]_[a-z]|succeeded|submitted|whenBusy/;
const schema = await readFile(new URL("../../src-tauri/schema.sql", import.meta.url), "utf8");
function savedStates(table: string) {
  const definition = schema.slice(schema.indexOf(`CREATE TABLE "${table}" (`));
  const list = definition.match(/^\s*(?:state|status) TEXT[^\n]*IN \(([^)]*)\)/m)?.[1] ?? "";
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? "");
}

test("every saved routine run state has words of its own in both languages", () => {
  const states = savedStates("routine_runs");
  assert.ok(states.includes("skipped_precheck") && states.length >= 10, states.join());
  for (const state of [...states, "running", "queued", "sleeping", "completed", "stopped"]) {
    const [english, korean] = [routineRun(state, en), routineRun(state, ko)];
    assert.doesNotMatch(english.label, internal, state);
    assert.match(korean.label, /^[가-힣·, ]+$/, state);
    if (state !== "uncertain") assert.notEqual(korean.label, routineRun("uncertain", ko).label);
  }
  assert.equal(routineRun("a_state_added_later", ko).label, "확인 필요");
});

test("the busy choices and the schedule are written in the chosen language", () => {
  assert.deepEqual(
    whenBusyOptions(ko).map((o) => [o.value, o.label]),
    [
      ["queue", "대기열에 넣기"],
      ["skip", "이번 실행 건너뛰기"],
      ["reject", "거절하고 기록 남기기"],
    ],
  );
  const at = { nextRun: "2030-01-02T00:00:00.000Z", repeat: "weekdays" };
  const when = () => "TIME";
  assert.equal(scheduleText(at, when, ko), "평일 · TIME");
  assert.equal(scheduleText(at, when, en), "Weekdays · TIME");
  const every = { ...at, scheduleKind: "interval" as const, intervalMinutes: 30 };
  assert.equal(
    scheduleText({ ...every, precheckCommand: "true" }, when, ko),
    "30분마다 · TIME · 사전 점검",
  );
  assert.equal(scheduleText(every, when, en), "Every 30 min · TIME");
  const cron = { ...at, scheduleKind: "cron" as const, cron: "0 9 * * 1" };
  assert.equal(scheduleText(cron, when, ko), "Cron 0 9 * * 1 · TIME");
  assert.equal(afterText("Briefing", "failure", ko), "Briefing · 실패·중단 후");
  assert.equal(afterText(undefined, null, en), "Earlier routine · after it succeeds");
});
