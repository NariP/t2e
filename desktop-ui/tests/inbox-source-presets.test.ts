import assert from "node:assert/strict";
import test from "node:test";
import { type Artifact, serviceBundle } from "../src/features/artifacts/author.ts";
import {
  buildNotificationConnectorOptions,
  hasActiveAccountForService,
  hasReconnectAccountForService,
  presetServiceId,
} from "../src/features/inbox/source-presets.ts";

test("an empty library offers six notification presets in a stable order", () => {
  const options = buildNotificationConnectorOptions([]);
  assert.deepEqual(
    options.map((item) => item.bundle.manifest.name),
    ["Slack", "Gmail", "Google Calendar", "Telegram", "Notion", "Figma"],
  );
  for (const item of options) {
    assert.equal(item.revision, 0);
    assert.equal(presetServiceId(item.id), item.bundle.manifest.provider);
    assert.equal(item.id, `preset:${item.bundle.manifest.provider}`);
  }
  assert.ok(!presetServiceId("preset:cloudResources"));
  assert.ok(!presetServiceId("slack"));
});

test("installed services replace their presets, retaining custom connectors and excluding resources", () => {
  const slack: Artifact = {
    id: "work-slack",
    revision: 2,
    bundle: serviceBundle("slack"),
    owner: "team",
    grants: [],
    origin: null,
    folder: "",
  };
  const resource = { ...slack, id: "resources-github", bundle: serviceBundle("githubResources") };
  const custom = { ...slack, id: "custom", bundle: serviceBundle("notion") };
  custom.bundle.manifest.provider = undefined;
  const options = buildNotificationConnectorOptions([resource, custom, slack]);
  assert.deepEqual(
    options.map((o) => o.id),
    [
      slack.id,
      "preset:googleGmail",
      "preset:googleCalendar",
      "preset:telegram",
      "preset:notion",
      "preset:figma",
      custom.id,
    ],
  );
  assert.equal(options[0].revision, 2);
});

test("service account hints separate active, migrated, archived and out-of-scope accounts", () => {
  const key = { id: "key", owner: "team", scope: ["team"], label: "Team", service: "slack" };
  const migrated = { ...key, needsReconnect: true };
  assert.equal(hasActiveAccountForService([key], "team", "slack"), true);
  assert.equal(hasReconnectAccountForService([key], "team", "slack"), false);
  assert.equal(hasActiveAccountForService([migrated], "team", "slack"), false);
  assert.equal(hasReconnectAccountForService([migrated], "team", "slack"), true);
  assert.equal(hasActiveAccountForService([key], "other", "slack"), false);
  assert.equal(hasReconnectAccountForService([migrated], "team", "figma"), false);
  assert.equal(hasActiveAccountForService([{ ...key, archived: true }], "team", "slack"), false);
  assert.equal(
    hasReconnectAccountForService([{ ...migrated, archived: true }], "team", "slack"),
    false,
  );
  for (const [provider, service] of [
    ["googleGmail", "gmail"],
    ["googleCalendar", "calendar"],
  ]) {
    assert.ok(hasActiveAccountForService([{ ...key, service }], "team", provider));
    assert.ok(
      hasActiveAccountForService([{ ...key, service: `google-${service}` }], "team", provider),
    );
  }
});
