import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
  addOrganization,
  decideKey,
  dispatchScoped,
  emptyDirectory,
  rememberKey,
  saveAccount,
} from "../../desktop-ui/src/features/organizations/policy.ts";

const ids = ["a", "b", "c"];
const organizations = ["personal", "work"];
const options = {
  seed: Number(process.env.FC_SEED ?? 20261209),
  numRuns: 300,
  ...(process.env.FC_PATH ? { path: process.env.FC_PATH } : {}),
};
function directory() {
  return addOrganization(emptyDirectory(), "work", "Work");
}
function compare(model, real) {
  for (const org of organizations) {
    const eligible = ids.filter((id) => model.grants.get(id)?.includes(org));
    const pref = model.preferred.get(org);
    const choice = decideKey(real.directory, org, "mail");
    if (pref || eligible.length === 1)
      assert.deepEqual(choice, { kind: "ready", id: pref ?? eligible[0] });
    else if (eligible.length) {
      assert.equal(choice.kind, "choose");
      assert.deepEqual([...choice.ids].sort(), eligible);
    } else assert.deepEqual(choice, { kind: "unavailable" });
  }
}

test("scope changes and revocations invalidate stored defaults across arbitrary command sequences", () => {
  const account = fc.constantFrom(...ids);
  const orgs = fc.subarray(organizations);
  const save = fc
    .tuple(account, orgs, fc.boolean(), fc.boolean())
    .map(([id, scope, archived, reconnect]) => ({
      check: () => true,
      run(model, real) {
        const granted = archived || reconnect ? [] : scope;
        model.grants.set(id, granted);
        for (const [org, pref] of model.preferred)
          if (pref === id && !granted.includes(org)) model.preferred.delete(org);
        real.directory = saveAccount(real.directory, {
          id,
          label: id,
          owner: "work",
          service: "mail",
          scope,
          archived,
          needsReconnect: reconnect,
        });
        compare(model, real);
      },
      toString: () => JSON.stringify(["save", id, scope, archived, reconnect]),
    }));
  const select = fc.tuple(account, fc.constantFrom(...organizations)).map(([id, org]) => ({
    check: () => true,
    run(model, real) {
      if (model.grants.get(id)?.includes(org)) {
        model.preferred.set(org, id);
        real.directory = rememberKey(real.directory, org, "mail", id);
      } else assert.throws(() => rememberKey(real.directory, org, "mail", id));
      compare(model, real);
    },
    toString: () => JSON.stringify(["select", id, org]),
  }));
  const commands = fc.commands([save, select], {
    maxCommands: 45,
    ...(process.env.FC_REPLAY_PATH ? { replayPath: process.env.FC_REPLAY_PATH } : {}),
  });
  fc.assert(
    fc.property(commands, (sequence) =>
      fc.modelRun(
        () => ({
          model: { grants: new Map(), preferred: new Map() },
          real: { directory: directory() },
        }),
        sequence,
      ),
    ),
    options,
  );
});

test("multi-target dispatch sends at most once to the intersection of live scopes", async () => {
  const scopes = fc.subarray(organizations);
  await fc.assert(
    fc.asyncProperty(
      scopes,
      scopes,
      scopes,
      fc.array(fc.constantFrom(...organizations, "unknown"), { minLength: 1, maxLength: 14 }),
      async (accountScope, actorScope, connectorScope, targets) => {
        const dir = saveAccount(directory(), {
          id: "a",
          label: "a",
          owner: "personal",
          service: "mail",
          scope: accountScope,
        });
        const sent = [];
        await dispatchScoped(
          () => dir,
          { current: null, targets, actorScope, connectorScope, service: "mail" },
          async (org, id) => sent.push([org, id]),
        );
        const expected = [...new Set(targets)].filter((org) =>
          [accountScope, actorScope, connectorScope].every((scope) => scope.includes(org)),
        );
        assert.deepEqual(
          sent,
          expected.map((org) => [org, "a"]),
        );
      },
    ),
    options,
  );
});
