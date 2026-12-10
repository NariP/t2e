import assert from "node:assert/strict";
import test from "node:test";
import { addOrganization } from "../desktop-ui/src/features/organizations/policy.ts";
import { makeRepository } from "../desktop-ui/src/features/organizations/repository.ts";

const fakeProfile = () => {
  let json = null;
  return {
    read: async () => JSON.parse(json),
    write: async (d) => {
      json = JSON.stringify(d);
    },
  };
};

test("independent profiles, re-open and concurrent writes to the directory", async () => {
  const a = fakeProfile();
  const b = fakeProfile();
  const repo = makeRepository(a);
  assert.deepEqual(
    (await repo.read()).organizations.map((x) => x.name),
    ["Personal"],
  );
  await Promise.all(["one", "two"].map((id) => repo.update((s) => addOrganization(s, id, id))));
  assert.deepEqual(
    (await makeRepository(a).read()).organizations.map((o) => o.name),
    ["Personal", "one", "two"],
  );
  assert.deepEqual(
    (await makeRepository(b).read()).organizations.map((o) => o.name),
    ["Personal"],
  );
});

test("corrupt data is reported without overwriting; rejected writes are recoverable", async () => {
  let writes = 0;
  const repo = makeRepository({
    read: async () => ({ accounts: [] }),
    write: async () => {
      writes++;
    },
  });
  await assert.rejects(
    repo.update((s) => s),
    /organization data/i,
  );
  assert.equal(writes, 0);
  const target = makeRepository(fakeProfile());
  await assert.rejects(
    target.update(() => {
      throw new Error("invalid");
    }),
  );
  await target.update((s) => addOrganization(s, "one", "One"));
  assert.equal((await target.read()).organizations.length, 2);
});

test("invalid persisted Git routing is reported before any mutation", async () => {
  const { emptyDirectory } = await import("../desktop-ui/src/features/organizations/policy.ts");
  const db = { ...emptyDirectory(), git: { profiles: "damaged", bindings: [] } };
  const repo = makeRepository({
    read: async () => db,
    write: () => assert.fail("corruption overwrite"),
  });
  await assert.rejects(repo.read(), /organization data/i);
});
