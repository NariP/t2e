import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { decideKey, emptyDirectory } from "../../desktop-ui/src/features/organizations/policy.ts";

test("selection examples sent to Lean match the actual organization account resolver", async () => {
  const cases = JSON.parse(
    await readFile(new URL("../../quality/formal/selection-cases.json", import.meta.url), "utf8"),
  );
  for (const row of cases) {
    const dir = emptyDirectory();
    dir.accounts = [1, 2, 9].map((k) => ({
      id: String(k),
      service: "test",
      owner: "personal",
      scope: row.allowed.includes(k) ? ["personal"] : [],
      label: "test",
    }));
    dir.defaults =
      row.preferred === null
        ? []
        : [{ org: "personal", service: "test", account: String(row.preferred) }];
    const choice = decideKey(
      dir,
      "personal",
      "test",
      row.explicit === null ? undefined : String(row.explicit),
    );
    assert.equal(
      choice.kind === "ready" ? Number(choice.id) : null,
      row.ready,
      JSON.stringify(row),
    );
  }
});
