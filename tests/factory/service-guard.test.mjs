import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  inspect,
  judge,
  judgeHosts,
  scan,
  serviceKinds,
  siteHosts,
} from "../../scripts/service-guard.mjs";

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

test("site addresses are listed once per file, without neutral hosts or Rust test code", () => {
  const rust = [
    'const API: &str = "https://api.tracker.dev/v1";',
    'const AGAIN: &str = "https://api.tracker.dev/v2";',
    'const HOOK: &str = "http://hooks.chat.dev/send";',
    'const LOCAL: [&str; 2] = ["http://localhost:3000", "http://127.0.0.1:8080/x"];',
    'const SAMPLE: [&str; 3] = ["https://files.example", "https://example.com/a", "https://a.test"];',
    "#[cfg(test)]",
    "mod tests {",
    '    const ONLY_HERE: &str = "https://only-in-tests.dev";',
    "}",
  ].join("\n");
  assert.deepEqual(siteHosts("src-tauri/src/a.rs", rust), ["api.tracker.dev", "hooks.chat.dev"]);
  assert.deepEqual(
    siteHosts("integrations/browser-engine/src/a.mjs", 'open("https://ads.shop.dev/new")'),
    ["ads.shop.dev"],
  );
  assert.deepEqual(siteHosts("a.mjs", 'open("https://docs.invalid/x")'), []);
});

test("a file may not gain a site address, and an address that left must leave the list", () => {
  const allowed = { "a.rs": ["api.one.dev", "two.dev"], "gone.rs": ["three.dev"] };
  assert.deepEqual(
    judgeHosts({ "a.rs": ["api.one.dev", "new.dev"], "b.mjs": ["four.dev"] }, allowed),
    {
      added: [
        { file: "a.rs", hosts: ["new.dev"] },
        { file: "b.mjs", hosts: ["four.dev"] },
      ],
      gone: [
        { file: "a.rs", hosts: ["two.dev"] },
        { file: "gone.rs", hosts: ["three.dev"] },
      ],
    },
  );
  assert.deepEqual(
    judgeHosts({ "a.rs": ["api.one.dev", "two.dev"], "gone.rs": ["three.dev"] }, allowed),
    { added: [], gone: [] },
  );
});

test("a project is scanned through the core and the whole browser engine, leaving tests and the screens' addresses out", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "t2e-service-guard-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const files = {
    "src-tauri/src/artifacts/manifest.rs": "pub enum Provider {\n    Slack,\n}\n",
    "src-tauri/src/send.rs": 'const HOOK: &str = "https://hooks.chat.dev/send";\n',
    "src-tauri/src/send_tests.rs": 'const HOOK: &str = "https://tests.chat.dev";\n// slack\n',
    "desktop-ui/src/panel.tsx": 'const link = "https://help.chat.dev";\nconst name = "Slack";\n',
    "integrations/agent-bridge/risk.ts": 'const host = "https://api.slack.dev";\n',
    "integrations/agent-bridge/node_modules/pkg/index.ts": 'const host = "https://slack.dev";\n',
    "integrations/browser-engine/src/worker.mjs": "export const run = () => 1;\n",
    "integrations/browser-engine/knowledge/workflows.json":
      '{"open":"https://ads.shop.dev/new","table":"campaign"}\n',
    "integrations/chrome-extension/popup.mjs": 'fetch("https://store.browser.dev/x");\n',
    "integrations/chrome-host/src/main.rs": 'const DOCS: &str = "https://example.com/docs";\n',
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(project, name)), { recursive: true });
    await writeFile(join(project, name), text);
  }
  const seen = await scan(project, ["slack", "campaign"]);
  assert.deepEqual(seen.found, {
    "src-tauri/src/artifacts/manifest.rs": [2],
    "desktop-ui/src/panel.tsx": [2],
    "integrations/agent-bridge/risk.ts": [1],
    "integrations/browser-engine/knowledge/workflows.json": [1],
  });
  assert.equal(seen.kinds, 1);
  assert.deepEqual(seen.hosts, {
    "integrations/agent-bridge/risk.ts": ["api.slack.dev"],
    "integrations/browser-engine/knowledge/workflows.json": ["ads.shop.dev"],
    "integrations/chrome-extension/popup.mjs": ["store.browser.dev"],
    "src-tauri/src/send.rs": ["hooks.chat.dev"],
  });
});
