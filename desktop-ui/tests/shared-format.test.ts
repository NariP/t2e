import assert from "node:assert/strict";
import test from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatNumber,
  formatTime,
  localDateKey,
} from "../src/lib/format.ts";

test("date, time and numeric displays follow the selected language while local date keys stay stable", () => {
  const day = new Date(2026, 1, 3, 23, 45, 6);
  for (const language of ["en", "ko"] as const) {
    setDisplayLanguage(language);
    const locale = language === "ko" ? "ko-KR" : "en-US";
    assert.equal(formatDate(day), day.toLocaleDateString(locale));
    assert.equal(formatTime(day), day.toLocaleTimeString(locale));
    assert.equal(formatDateTime(day.getTime()), day.toLocaleString(locale));
    assert.equal(
      formatNumber(1250000, { notation: "compact" }),
      new Intl.NumberFormat(locale, { notation: "compact" }).format(1250000),
    );
    assert.equal(localDateKey(day), "2026-02-03");
  }
  assert.equal(localDateKey("invalid"), "");
});

test("file sizes use the same decimal scale for tiny files, attachments and large storage totals", () => {
  assert.deepEqual(
    [-1, 999, 1000, 1500000, 2000000000, 1234000000000].map((v) => formatBytes(v)),
    ["0 B", "999 B", "1.0 KB", "1.5 MB", "2.0 GB", "1.2 TB"],
  );
});
