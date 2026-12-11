import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { serviceBundle } from "../src/features/artifacts/author.ts";

test("service connector bundles declare the credential header their service adapter needs", () => {
  const polish = JSON.parse(
    readFileSync(
      new URL("../../integrations/gemini-polish/artifact.json", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(polish.auth, { header: "x-goog-api-key" });
  assert.deepEqual(serviceBundle("figma").manifest.auth, { header: "X-Figma-Token" });
  for (const id of ["slack", "notion", "telegram", "googleCalendar"] as const)
    assert.equal(serviceBundle(id).manifest.auth, undefined, id);
});
