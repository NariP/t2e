import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect, judge, serviceKinds } from "../../scripts/service-guard.mjs";

const names = ["slack", "google", "cloud run", "open-meteo"];

test("a line counts when core code names a watched service or one fixed service kind", () => {
  const rust = [
    "fn send(provider: &Provider) {",
    "    match provider {",
    "        Provider::Slack => post(),",
    '        _ => get("https://generativelanguage.googleapis.com"),',
    "    }",
    '    let host = "hooks.slack.com";',
    '    let label = "Google Calendar";',
    '    let runs = "Cloud Run";',
    "    let slackened = 1;",
    "}",
    "#[cfg(test)]",
    "mod tests {",
    '    const SAMPLE: &str = "slack";',
    "}",
  ].join("\n");
  assert.deepEqual(inspect("src-tauri/src/a.rs", rust, names), [3, 6, 7, 8]);
  const screen =
    'const weather = "open-meteo";\nconst title = "Notes";\nif (kind === "SLACK") go();';
  assert.deepEqual(inspect("desktop-ui/src/a.tsx", screen, names), [1, 3]);
});

test("the fixed list of service kinds is counted from the enum", () => {
  const manifest =
    "pub enum Kind { A }\npub enum Provider {\n    Slack,\n    Notion,\n    OpenMeteo,\n}\nimpl Provider {}";
  assert.equal(serviceKinds(manifest), 3);
});

test("a file may name services less often than its ceiling but never more, and the kinds may not grow", () => {
  const baseline = { kinds: 2, files: { "a.rs": 2, "b.ts": 3, "gone.ts": 1 } };
  const grown = judge({ kinds: 3, found: { "a.rs": [1, 2, 3], "new.rs": [4] } }, baseline);
  assert.deepEqual(grown.over.map((item) => item.file).sort(), ["a.rs", "new.rs"]);
  assert.equal(grown.kinds, "The fixed list of services grew to 3, ceiling 2.");
  const shrunk = judge({ kinds: 1, found: { "a.rs": [1, 2], "b.ts": [9] } }, baseline);
  assert.deepEqual(shrunk.over, []);
  assert.deepEqual(shrunk.under.map((item) => item.file).sort(), ["b.ts", "gone.ts"]);
  assert.equal(shrunk.kinds, "The fixed list of services shrank to 1, ceiling still 2.");
  assert.equal(
    judge({ kinds: 2, found: { "a.rs": [1, 2], "b.ts": [1, 2, 3], "gone.ts": [1] } }, baseline)
      .kinds,
    null,
  );
});
