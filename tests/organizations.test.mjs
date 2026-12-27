import assert from "node:assert/strict";
import test from "node:test";
import {
  addOrganization,
  changeOrganization,
  decideKey,
  emptyDirectory,
  saveAccount,
} from "../desktop-ui/src/features/organizations/policy.ts";

const scope = ["personal", "work"];
const withDefault = (s, org, service, account) => ({
  ...s,
  defaults: [
    ...s.defaults.filter((row) => row.org !== org || row.service !== service),
    { org, service, account },
  ],
});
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
  s = withDefault(s, "work", "mail", "b");
  assert.deepEqual(decideKey(s, "work", "mail"), { kind: "ready", id: "b" });
  assert.deepEqual(decideKey(s, "work", "mail", "a"), { kind: "ready", id: "a" });
  assert.equal(decideKey(s, "personal", "mail").kind, "choose");
  assert.equal(decideKey(s, "work", "other", "b").kind, "unavailable");
  s = saveAccount(s, account("a", "personal", ["personal"]));
  assert.equal(decideKey(s, "work", "mail", "a").kind, "unavailable");
  assert.deepEqual(decideKey(withDefault(s, "work", "mail", "a"), "work", "mail"), {
    kind: "ready",
    id: "b",
  });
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
  let d = withDefault(directory(), "work", "mail", "a");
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
