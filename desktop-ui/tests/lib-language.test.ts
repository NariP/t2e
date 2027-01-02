import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarTiming } from "../src/lib/calendar-agenda.ts";
import { storageItemLabel } from "../src/lib/storage.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const en = textFor("en");
const ko = textFor("ko");
type Case = [name: string, run: (t: Text) => unknown, english: unknown, korean: unknown];

function both(cases: Case[]) {
  for (const [name, run, english, korean] of cases)
    test(name, () => {
      assert.deepEqual(run(ko), korean, `${name} in Korean`);
      assert.deepEqual(run(en), english, `${name} in English`);
    });
}

both([
  [
    "a calendar notice without a time",
    (t) => calendarTiming({ body: "" } as never, t),
    "Check the time",
    "시간 확인 필요",
  ],
  [
    "storage groups",
    (t) =>
      ["cache/a", "temp/b", "media/c", "sessions/d", "attachments/e", "other/f"].map(
        (id) => storageItemLabel(t, id).group,
      ),
    ["Cache", "Temporary files", "Finished media", "Archived sessions", "Attachments", "other"],
    ["캐시", "임시 파일", "완성물", "보관 세션", "첨부", "other"],
  ],
]);
