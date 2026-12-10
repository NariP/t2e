import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptDirectory,
  initialAccountScope,
} from "../../desktop-ui/src/features/onboarding/mapping.ts";
import {
  addOrganization,
  decideKey,
  emptyDirectory,
} from "../../desktop-ui/src/features/organizations/policy.ts";

test("one shared account retains the reviewed set, reconnect gate and identity on repeat import", () => {
  const s = emptyDirectory();
  const proposals = [{ id: "studio", name: "Studio" }];
  const mapped = { hobby: "personal", Studio: "studio" };
  const legacy = {
    id: "49dcd8b40b3b4c4f87659805004da0b1",
    sourceOrg: "shared",
    service: "mail",
    kind: "api-key",
    label: "Inbox",
    archived: false,
  };
  const initial = initialAccountScope(legacy, mapped);
  assert.deepEqual(initial, { owner: "personal", scope: ["personal", "studio"] });
  const items = [{ ...legacy, ...initial }];
  const registered = acceptDirectory(s, proposals, mapped, items);
  assert.equal(registered.accounts.length, 1);
  assert.equal(registered.accounts[0].needsReconnect, true);
  assert.equal(decideKey(registered, "studio", "mail").kind, "unavailable");
  const next = addOrganization(registered, "later", "Later");
  assert.deepEqual(acceptDirectory(next, proposals, mapped, items).accounts[0].scope, [
    "personal",
    "studio",
  ]);
  assert.equal(initialAccountScope({ ...legacy, sourceOrg: "Studio" }, mapped).owner, "studio");
  assert.deepEqual(initialAccountScope({ ...legacy, sourceOrg: "Studio" }, mapped).scope, [
    "studio",
  ]);
  assert.throws(() =>
    acceptDirectory(s, proposals, mapped, [{ ...legacy, owner: "studio", scope: ["other"] }]),
  );
});
