import assert from "node:assert/strict";
import { test } from "node:test";
import { botOrg, botScopeLabel, groupByOrg } from "../src/lib/bot-org.ts";
import { organizationName, setOrganizations } from "../src/lib/orgs.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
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
  const groups = groupByOrg(rows, (r) => r.o, textFor("ko"));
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
test("a bot's scope badge shows organization names, never their ids", () => {
  const orgs = [
    { id: "00000000-0000-4000-8000-000000000001", name: "globex" },
    { id: "acme", name: "Acme" },
  ];
  const own = [
    { id: "p1", org: "00000000-0000-4000-8000-000000000001" },
    { id: "p2", org: "acme" },
    { id: "p3", org: "acme" },
  ];
  assert.equal(
    botScopeLabel(
      { scope: { kind: "orgs", orgs: [orgs[0].id, "acme"] }, projectId: "" },
      own,
      textFor("ko"),
      orgs,
    ),
    "globex, Acme",
  );
  assert.equal(
    botScopeLabel(
      { scope: { kind: "projects", ids: ["p2", "p3"] }, projectId: "p2" },
      own,
      textFor("ko"),
      orgs,
    ),
    "Acme",
  );
  assert.equal(botScopeLabel({ projectId: "p1" }, own, textFor("ko"), orgs), "globex");
  assert.equal(
    botScopeLabel({ scope: { kind: "all" }, projectId: "" }, own, textFor("ko"), orgs),
    "전체 프로젝트",
  );
  assert.equal(botScopeLabel({ projectId: "gone" }, own, textFor("ko"), orgs), "프로젝트 없음");
});

test("organization names and a bot's scope", () => {
  const run = (t: Text) => {
    setOrganizations([{ id: "acme", name: "Acme" }]);
    return [
      organizationName("all", t),
      organizationName("shared", t),
      organizationName("gone", t),
      botScopeLabel({ scope: { kind: "all" }, projectId: "" }, [], t),
      botScopeLabel({ projectId: "missing" }, [], t),
      groupByOrg([{ o: "shared" }], (r) => r.o, t).map((g) => g.label),
    ];
  };
  assert.deepEqual(run(textFor("ko")), [
    "전체",
    "공유",
    "알 수 없는 조직",
    "전체 프로젝트",
    "프로젝트 없음",
    ["공유"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    "All",
    "Shared",
    "Unknown organization",
    "All projects",
    "No projects",
    ["Shared"],
  ]);
});
