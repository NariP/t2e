import assert from "node:assert/strict";
import { test } from "node:test";
import { withSharedRecords } from "../src/lib/shared-records.ts";
test("shared accounts retain identity across organizations without leaking organization accounts", () => {
  const shared = [{ id: "common", name: "personal" }];
  const hobby = withSharedRecords([{ id: "hobby", name: "hobby" }], shared);
  const globex = withSharedRecords([{ id: "globex", name: "work" }], shared);
  assert.deepEqual(
    hobby.map((x) => x.id),
    ["hobby", "common"],
  );
  assert.deepEqual(
    globex.map((x) => x.id),
    ["globex", "common"],
  );
  assert.equal(hobby[1].shared, true);
  assert.equal(globex[1].shared, true);
  assert.equal("shared" in shared[0], false);
});
test("same shared space is not duplicated and stays editable by its owner", () => {
  const shared = [{ id: "common", name: "personal" }];
  assert.deepEqual(withSharedRecords(shared, shared), shared);
});
