import assert from "node:assert/strict";
import { test } from "node:test";
import {
  discoveredHostOptions,
  formatWorkerSource,
  workerConnectorOptions,
} from "../src/features/jobs/worker-policy.ts";
import { textFor } from "../src/lib/translation.ts";

type Language = "en" | "ko";

function labels(language: Language) {
  const t = textFor(language);
  return [
    workerConnectorOptions(t, [])[0]?.label,
    formatWorkerSource(t, {}, []),
    discoveredHostOptions(t, [{ alias: "box" }]).at(-1)?.label,
  ];
}

test("cloud server source labels follow the display language", () => {
  assert.deepEqual(labels("en"), [
    "Direct connection",
    "Direct connection",
    "Enter manually (advanced)",
  ]);
  assert.deepEqual(labels("ko"), ["직접 연결", "직접 연결", "직접 입력 (고급)"]);
});
