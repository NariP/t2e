import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as mentions from "../src/lib/bot-mentions.ts";
import type { BotRow } from "../src/lib/bots.ts";
import { textFor } from "../src/lib/translation.ts";

const bots = ["Planner", "Editor"].map((name, index) => ({
  name,
  id: name,
  org: String(index),
  status: "active",
  scope: { kind: "all" },
})) as BotRow[];
const peers = ["Pickle", "Muse"].map((name) => ({
  id: name,
  name,
  packageId: name,
  driver: "demo",
  org: "1",
  grants: ["0"],
}));
const project = { spaceKind: "project", bots, peers, org: "0", projectId: "p" } as const;
const routing = () => import("../src/lib/meeting-routing.ts");

test("peer suggestions respect grants, eligibility and unified visibility", () => {
  const rows = [
    ...peers,
    { ...peers[0]!, org: "2", grants: [] },
    { ...peers[0]!, canJoinMeeting: false },
  ];
  assert.deepEqual(mentions.matchMentionTargets([], rows, "@", project).peers, peers);
  assert.equal(mentions.matchMentionTargets([], rows, "@", { org: "all" }).peers.length, 3);
  assert.equal(mentions.matchMentionTargets([], rows, "@mu", { org: "1" }).peers.length, 1);
});

test("external labels follow display language", () => {
  assert.deepEqual(mentions.peerLabels(textFor("en")), {
    group: "External peers",
    kind: "External",
  });
  assert.deepEqual(mentions.peerLabels(textFor("ko")), { group: "외부 동료", kind: "외부" });
});

for (const [spaceKind, text, expected] of [
  ["today", "@Planner", true],
  ["today", "@Planner @Editor @Pickle", true],
  ["today", "@Pickle", true],
  ["project", "@Planner", false],
  ["project", "@Pickle", true],
  ["project", "@Pickle @Muse @Planner", true],
  ["project", "mail@Pickle @Muse2", false],
  ["project", "@{Pickle}!", true],
  ["project", "@Planner @Planner", false],
] as const) {
  test(`${spaceKind} ${text}`, async () => {
    const { shouldRouteInlineMeeting } = await routing();
    const org = spaceKind === "today" ? "all" : project.org;
    assert.equal(shouldRouteInlineMeeting({ ...project, spaceKind, text, org }), expected);
  });
}
for (const flag of ["hasAttachments", "isFollowup", "hasCustomProvider"]) {
  test(flag, async () => {
    const { shouldRouteInlineMeeting } = await routing();
    assert.equal(shouldRouteInlineMeeting({ ...project, text: "@Pickle", [flag]: true }), false);
  });
}
test("meeting context resolves organization, thread space and language", async () => {
  const { meetingContext } = await routing();
  assert.deepEqual(
    meetingContext(bots, peers, { prompt: "@Planner @Editor", org: "all", language: "en" }),
    { organization: "all", spaceId: "today", language: "en" },
  );
  assert.deepEqual(
    meetingContext(bots, peers, { prompt: "@Pickle", org: "0", spaceId: "p", language: "ko" }),
    { organization: "0", spaceId: "p", language: "ko" },
  );
  const host = readFileSync("src/lib/host-collaboration.ts", "utf8");
  assert.match(host, /submissionThread", space/);
  assert.match(host, /spaceId: space/);
});
test("phone shares routing across spaces", () => {
  assert.match(readFileSync("src/components/remote-app.tsx", "utf8"), /phoneMeeting\(/);
  const phone = readFileSync("src/lib/peer-mentions.ts", "utf8");
  assert.match(phone, /shouldRouteInlineMeeting\(/);
  assert.match(phone, /assistant \? "today" : "project"/);
});
