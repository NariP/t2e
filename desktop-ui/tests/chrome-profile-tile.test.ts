import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const profiles = [
  { id: "Profile 2", name: "example.com", account: "a•••@example.com" },
  { id: "Profile 3", name: "example.com", account: "b•••@example.com" },
  { id: "Profile 4", name: "Personal" },
  { id: "Profile 5", name: "Personal" },
  { id: "Default", name: "Solo", account: "solo@example.com" },
];
const states = ["idle", "pending", "paired", "failed", "idle"];

test("a profile card lays out its icon, name and state mark in one row, and same-named profiles are told apart by account or folder", async (t) => {
  const { doc } = await renderComponent(t, {
    component: `<ul>{profiles.map((p, at) => <li key={p.id}><ProfileTile profile={p} same={profiles} state={states[at]} language="en" disabled={false} onConnect={() => {}} onDisconnect={() => {}} /></li>)}</ul>`,
    setup: `
      import { ProfileTile } from "./features/onboarding/ProfileTile";
      const profiles = ${JSON.stringify(profiles)};
      const states = ${JSON.stringify(states)};
    `,
  });
  const cards = [...doc.querySelectorAll("li > *")];
  assert.deepEqual(
    cards.map((card) =>
      [...card.querySelectorAll("span.truncate > span")].map((el) => el.textContent),
    ),
    [
      ["example.com", "a•••@example.com"],
      ["example.com", "b•••@example.com"],
      ["Personal", "Profile 4"],
      ["Personal", "Profile 5"],
      ["Solo"],
    ],
  );
  for (const card of cards) {
    assert.match(card.className, /\bflex\b/u);
    assert.match(card.className, /\bitems-center\b/u);
    assert.doesNotMatch(card.className, /flex-col/u);
    assert.equal(card.firstElementChild.tagName.toLowerCase(), "svg");
  }
  const mark = (card: Element) => card.querySelector('[role="img"]')?.getAttribute("aria-label");
  assert.deepEqual(cards.map(mark), [
    undefined,
    "Connecting",
    "Connected",
    "Not connected",
    undefined,
  ]);
  assert.equal(cards[1].getAttribute("aria-pressed"), "true");
  assert.equal(cards[0].tagName, "BUTTON");
  assert.equal(cards[2].tagName, "DIV");
  assert.deepEqual(
    cards.map((card) => [...card.querySelectorAll("button")].map((b) => b.textContent)),
    [[], [], ["Disconnect"], [], []],
  );
  assert.equal(cards[4].querySelector("[title]").getAttribute("title"), "solo@example.com");
});
