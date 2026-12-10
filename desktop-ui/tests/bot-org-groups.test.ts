import assert from "node:assert/strict";
import { test } from "node:test";
import { botOrg, groupByOrg } from "../src/lib/bot-org.ts";
import { setOrganizations } from "../src/lib/orgs.ts";
setOrganizations(["hobby", "globex", "acme"].map((id) => ({ id, name: id })));
const projects = [
  { id: "hb", org: "acme" },
  { id: "ag", org: "globex" },
] as any[];
test("a bot belongs to the org of its scope or of its projects", () => {
  assert.equal(
    botOrg({ scope: { kind: "orgs", orgs: ["globex"] }, projectId: "x" }, projects),
    "globex",
  );
  assert.equal(
    botOrg({ scope: { kind: "projects", ids: ["hb"] }, projectId: "hb" }, projects),
    "acme",
  );
  assert.equal(botOrg({ scope: { kind: "all" }, projectId: "hb" }, projects), "shared");
});
test("every bot is shown, grouped in fixed org order, keeping order inside a group", () => {
  const rows = [
    { n: "a", o: "hobby" },
    { n: "b", o: "acme" },
    { n: "c", o: "globex" },
    { n: "d", o: "acme" },
    { n: "e", o: "team-x" },
  ];
  const groups = groupByOrg(rows, (r) => r.o);
  assert.deepEqual(
    groups.map((g) => g.id),
    ["acme", "globex", "hobby", "team-x"],
  );
  assert.deepEqual(
    groups[0].rows.map((r) => r.n),
    ["b", "d"],
  );
  assert.equal(groups.flatMap((g) => g.rows).length, rows.length);
});
