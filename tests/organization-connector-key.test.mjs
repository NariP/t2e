import assert from "node:assert/strict";
import test from "node:test";
import {
  bindConnector,
  forgetBinding,
  resolveConnectorKey,
} from "../desktop-ui/src/features/organizations/connector-policy.ts";
import {
  emptyDirectory,
  saveAccount,
  setArchived,
} from "../desktop-ui/src/features/organizations/policy.ts";
const ref = {
  connectorId: "library-item",
  org: "personal",
  origin: "https://mail.example.invalid",
};
function accounts() {
  let s = emptyDirectory();
  for (const id of ["first", "second"])
    s = saveAccount(s, {
      id,
      owner: "personal",
      scope: ["personal"],
      label: "Mail",
      service: "mail",
    });
  return s;
}
test("connector credential requires a user binding, with origin, service, local installation and organization checked", () => {
  const s = accounts();
  assert.deepEqual(resolveConnectorKey(s, ref, false), { kind: "anonymous" });
  assert.deepEqual(resolveConnectorKey(s, ref, true), { kind: "unbound" });
  assert.throws(() => bindConnector(s, { ...ref, origin: "http://wrong.invalid" }, "mail"));
  let bound = bindConnector(s, ref, "mail", "first");
  assert.deepEqual(resolveConnectorKey(bound, ref, true), { kind: "ready", id: "first" });
  assert.deepEqual(
    resolveConnectorKey(bound, { ...ref, origin: "https://other.example.invalid" }, false),
    { kind: "unavailable" },
  );
  assert.equal(resolveConnectorKey(bound, { ...ref, connectorId: "copy" }, true).kind, "unbound");
  bound = setArchived(bound, "first", true);
  assert.equal(resolveConnectorKey(bound, ref, true).kind, "unavailable");
  assert.equal(resolveConnectorKey(forgetBinding(bound, ref), ref, true).kind, "unbound");
});
test("default choice remains scoped and can be replaced with a direct binding", () => {
  const s = bindConnector(accounts(), ref, "mail");
  assert.deepEqual(resolveConnectorKey(s, ref, true), {
    kind: "choose",
    ids: ["first", "second"],
    service: "mail",
  });
  const defaulted = { ...s, defaults: [{ org: "personal", service: "mail", account: "first" }] };
  assert.deepEqual(resolveConnectorKey(defaulted, ref, true), { kind: "ready", id: "first" });
  assert.deepEqual(
    resolveConnectorKey(bindConnector(defaulted, ref, "mail", "second"), ref, true),
    { kind: "ready", id: "second" },
  );
});
