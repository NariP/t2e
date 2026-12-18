import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const profiles = [
  { id: "Profile 2", name: "example.com", account: "a•••@example.com" },
  { id: "Profile 3", name: "example.com", account: "b•••@example.com" },
  { id: "Profile 4", name: "Personal" },
  { id: "Profile 5", name: "Personal" },
  { id: "Default", name: "Solo" },
];

test("profiles with the same name are told apart by account, or by folder when there is none", async (t) => {
  const { doc } = await renderComponent(t, {
    component: `<ul>{profiles.map((p) => <ProfileRow key={p.id} profile={p} same={profiles} action="연결" busy={false} onAction={() => {}} />)}</ul>`,
    setup: `
      import { ProfileRow } from "./features/onboarding/ProfileRow";
      const profiles = ${JSON.stringify(profiles)};
    `,
  });
  const rows = [...doc.querySelectorAll("li")].map((row) =>
    [...row.querySelectorAll("span span")].map((el) => el.textContent),
  );
  assert.deepEqual(rows, [
    ["example.com", "a•••@example.com"],
    ["example.com", "b•••@example.com"],
    ["Personal", "Profile 4"],
    ["Personal", "Profile 5"],
    ["Solo"],
  ]);
});
