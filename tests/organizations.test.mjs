import assert from "node:assert/strict";
import test from "node:test";
import {
  addOrganization,
  changeOrganization,
  decideKey,
  dispatchScoped,
  emptyDirectory,
  initialOwner,
  listCandidates,
  rememberKey,
  resolveTargets,
  saveAccount,
} from "../desktop-ui/src/features/organizations/policy.ts";

const scope = ["personal", "work"];
const context = { current: "work", actorScope: scope, connectorScope: scope, service: "mail" };
const account = (id, owner, allowed) => ({
  id,
  label: "Writer",
  service: "mail",
  owner,
  scope: allowed,
});
function directory() {
  let s = addOrganization(emptyDirectory(), "work", "Studio");
  s = addOrganization(s, "other", "Other");
  return saveAccount(s, account("a", "personal", scope));
}

test("AC-02 stable organization identity, automatic color, rename and recolor", () => {
  const d = directory();
  assert.match(d.organizations[1].color, /^#[0-9a-f]{6}$/i);
  const after = changeOrganization(d, "work", " Studio 2 ", "#222233");
  assert.deepEqual(after.organizations[1], { id: "work", name: "Studio 2", color: "#222233" });
  assert.equal(after.accounts[0].scope[1], "work");
  assert.throws(() => addOrganization(d, "dup", " studio "));
  assert.throws(() => changeOrganization(d, "missing", "New", "#ffffff"));
});

test("AC-03 all maps to Personal only when creating projects or bots", () => {
  assert.equal(initialOwner("project", null), "personal");
  assert.equal(initialOwner("bot", null), "personal");
  assert.equal(initialOwner("account", null), null);
  assert.equal(initialOwner("project", "work"), "work");
});

test("AC-04 actual scope controls eligibility independently of ownership", () => {
  let s = directory();
  assert.deepEqual(decideKey(s, "work", "mail"), { kind: "ready", id: "a" });
  assert.equal(decideKey(s, "other", "mail").kind, "unavailable");
  s = saveAccount(s, account("a", "personal", ["work"]));
  assert.equal(s.accounts.length, 1);
  assert.equal(decideKey(s, "personal", "mail").kind, "unavailable");
  assert.throws(() => saveAccount(s, account("x", "work", ["unknown"])));
});

test("AC-05 AC-06 explicit and default priorities, remembers choice per service and organization", () => {
  let s = saveAccount(directory(), account("b", "work", scope));
  assert.deepEqual(decideKey(s, "work", "mail"), { kind: "choose", ids: ["a", "b"] });
  s = rememberKey(s, "work", "mail", "b");
  assert.deepEqual(decideKey(s, "work", "mail"), { kind: "ready", id: "b" });
  assert.deepEqual(decideKey(s, "work", "mail", "a"), { kind: "ready", id: "a" });
  assert.equal(decideKey(s, "personal", "mail").kind, "choose");
  assert.equal(decideKey(s, "work", "other", "b").kind, "unavailable");
  s = saveAccount(s, account("a", "personal", ["personal"]));
  assert.equal(decideKey(s, "work", "mail", "a").kind, "unavailable");
  assert.throws(() => rememberKey(s, "work", "mail", "a"));
});

test("AC-50 AC-54 all view pauses before any call, distinct explicit destinations enforce actor, connector and account scope", async () => {
  const calls = [];
  const send = async (org, key) => {
    calls.push([org, key]);
  };
  const s = directory();
  const run = (c, read = () => s) => dispatchScoped(read, c, send);
  assert.equal((await run({ ...context, current: null })).kind, "choose-organization");
  assert.deepEqual(calls, []);
  assert.deepEqual(resolveTargets(s, { ...context, current: null }).ids, scope);
  await run({ ...context, current: null, targets: ["work"] });
  assert.deepEqual(calls, [["work", "a"]]);
  calls.length = 0;
  const res = await run({
    ...context,
    actorScope: ["work"],
    targets: ["work", "personal", "work"],
  });
  assert.deepEqual(calls, [["work", "a"]]);
  assert.equal(res.results.find((r) => r.org === "personal").kind, "denied");
  calls.length = 0;
  await run({ ...context, connectorScope: ["personal"] });
  assert.deepEqual(calls, []);
  let current = s;
  await dispatchScoped(
    () => current,
    { ...context, targets: scope },
    async (org, key) => {
      calls.push([org, key]);
      current = saveAccount(current, account("a", "personal", ["personal"]));
    },
  );
  assert.deepEqual(calls, [["personal", "a"]]);
});

test("same-name resources default to current ownership, explicit choice includes only visible IDs", () => {
  const resources = [
    { id: "work-item", label: "Report", owner: "work", scope: ["work"] },
    { id: "own-item", label: "Report", owner: "personal", scope },
  ];
  assert.deepEqual(
    listCandidates(resources, "work", "Report").map((x) => x.id),
    ["work-item"],
  );
  assert.deepEqual(
    listCandidates(resources, "work", "Report", true).map((x) => x.id),
    ["work-item", "own-item"],
  );
  assert.deepEqual(listCandidates(resources, "other", "Report", true), []);
});

test("a shared resource is only discoverable for an explicit request", () => {
  const rows = [{ id: "outside", label: "Report", owner: "personal", scope }];
  assert.deepEqual(listCandidates(rows, "work", "Report"), []);
  assert.deepEqual(listCandidates(rows, "work", "Report", true), rows);
});

test("AC-07 assigned repository identity precedes organization default", async () => {
  const { addGitProfile, routeGitProfile, bindGitProfile } = await import(
    "../desktop-ui/src/features/organizations/git-policy.ts"
  );
  let d = directory();
  d = addGitProfile(d, { id: "a", name: "One", email: "a@example.invalid", org: "work" });
  d = addGitProfile(d, { id: "b", name: "Two", email: "b@example.invalid", org: "work" });
  d = bindGitProfile(d, "work", null, "a");
  d = bindGitProfile(d, "work", "/selected/repo", "b");
  assert.equal(routeGitProfile(d, "work", "/selected/repo")?.id, "b");
  assert.equal(routeGitProfile(d, "work", "/other/repo")?.id, "a");
  assert.equal(routeGitProfile(d, "personal", "/selected/repo"), null);
});

test("archiving an account revokes grants, forgets default and retains owner metadata for restore", async () => {
  const { setArchived } = await import("../desktop-ui/src/features/organizations/policy.ts");
  let d = rememberKey(directory(), "work", "mail", "a");
  d = setArchived(d, "a", true);
  assert.equal(d.accounts[0].owner, "personal");
  assert.equal(decideKey(d, "work", "mail", "a").kind, "unavailable");
  assert.equal(d.defaults.length, 0);
  d = setArchived(d, "a", false);
  assert.deepEqual(decideKey(d, "work", "mail"), { kind: "ready", id: "a" });
});

test("imported pending credentials remain visible for reconnect but cannot be invoked", () => {
  const s = saveAccount(directory(), { ...account("a", "personal", scope), needsReconnect: true });
  assert.equal(s.accounts[0].needsReconnect, true);
  assert.equal(decideKey(s, "work", "mail", "a").kind, "unavailable");
  const ready = saveAccount(s, { ...s.accounts[0], needsReconnect: false });
  assert.equal(decideKey(ready, "work", "mail", "a").kind, "ready");
});

test("editing a visible account preserves hidden organizations and rejects concurrent credential changes", async () => {
  const { applyAccountEdit } = await import("../desktop-ui/src/features/organizations/policy.ts");
  const d = directory();
  const actual = d.accounts[0];
  const visible = { ...actual, scope: ["work"] };
  const updated = applyAccountEdit(d, visible, ["work"], {
    ...visible,
    label: "Renamed",
    secretRef: "rotated",
  });
  assert.deepEqual(updated.accounts[0].scope.sort(), ["personal", "work"]);
  assert.equal(updated.accounts[0].secretRef, "rotated");
  assert.throws(
    () => applyAccountEdit(updated, visible, ["work"], { ...visible, label: "stale" }),
    /changed/i,
  );
});

test("editing a provider session allows scopes and labels but keeps the provider-managed secret and type", async () => {
  const { applyAccountEdit } = await import("../desktop-ui/src/features/organizations/policy.ts");
  const stored = saveAccount(emptyDirectory(), {
    ...account("telegram", "personal", ["personal"]),
    kind: "session",
    service: "telegram",
    secretRef: "session-reference",
  });
  const before = stored.accounts[0];
  assert.throws(() =>
    applyAccountEdit(stored, before, ["personal"], { ...before, kind: "api-key" }),
  );
  assert.throws(() =>
    applyAccountEdit(stored, before, ["personal"], { ...before, secretRef: "replacement" }),
  );
  assert.equal(
    applyAccountEdit(stored, before, ["personal"], { ...before, label: "Alerts" }).accounts[0]
      .label,
    "Alerts",
  );
});
