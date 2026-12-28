import assert from "node:assert/strict";
import test from "node:test";
import { browserLoginOptions, browserTags } from "../src/lib/browser-login-options.ts";
import { setOrganizations } from "../src/lib/orgs.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
test("lists configured organizations and a multiply selected account once", () => {
  setOrganizations([
    { id: "personal", name: "Personal" },
    { id: "team", name: "Team" },
  ]);
  const shared = { id: "youtube-existing", label: "My Google · 공용" };
  const groups = browserTags.map((org) => ({
    org,
    spaces: [{ id: org, label: "조직 기본 로그인" }, shared],
  }));
  const options = browserLoginOptions(groups, textFor("ko"));
  assert.deepEqual(
    options.filter((o) => !o.value.startsWith("youtube-")).map((o) => o.value),
    [...browserTags],
  );
  assert.equal(options.length, 3);
  assert.equal(options.find((o) => o.value === shared.id)?.org, "personal");
  assert.equal(options[0].label, "Personal · 기본 로그인");
  assert.equal(options.filter((o) => o.value === shared.id).length, 1);
});
test("preserves private login IDs and owning tags", () => {
  const options = browserLoginOptions(
    [
      { org: "hobby", spaces: [{ id: "youtube-personal", label: "Personal" }] },
      { org: "acme", spaces: [{ id: "youtube-work", label: "Work" }] },
    ],
    textFor("ko"),
  );
  assert.deepEqual(
    options.map((o) => [o.value, o.org]),
    [
      ["youtube-personal", "hobby"],
      ["youtube-work", "acme"],
    ],
  );
});

test("the default browser sign-in", () => {
  const run = (t: Text) => {
    setOrganizations([{ id: "acme", name: "Acme" }]);
    return browserLoginOptions([{ org: "acme", spaces: [{ id: "acme", label: "x" }] }], t).map(
      (o) => o.label,
    );
  };
  assert.deepEqual(run(textFor("ko")), ["Acme · 기본 로그인"]);
  assert.deepEqual(run(textFor("en")), ["Acme · Default sign-in"]);
});

test("Stored shared labels in either language do not gain an organization suffix", () => {
  for (const lang of ["ko", "en"] as const)
    for (const label of ["Mail · 공용", "Mail · Shared", "Mail · Shared space"]) {
      const [option] = browserLoginOptions(
        [{ org: "work", spaces: [{ id: "other", label }] }],
        textFor(lang),
      );
      assert.equal(option?.label, label.endsWith("space") ? `${label} · work` : label);
    }
});
