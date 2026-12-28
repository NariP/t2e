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
    const key = item.bundle.manifest.service ?? item.bundle.manifest.provider;
    assert.equal(presetServiceId(item.id), key);
    assert.equal(item.id, `preset:${key}`);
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
  custom.bundle.manifest.service = undefined;
  const options = buildNotificationConnectorOptions([resource, custom, slack]);
  assert.deepEqual(
    options.map((o) => o.id),
    [
      slack.id,
      "preset:google-gmail",
      "preset:google-calendar",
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
    ["google-gmail", "gmail"],
    ["google-calendar", "calendar"],
  ]) {
    assert.ok(hasActiveAccountForService([{ ...key, service }], "team", provider));
    assert.ok(
      hasActiveAccountForService([{ ...key, service: `google-${service}` }], "team", provider),
    );
  }
});

test("declared notification sources supply both guides and connector paths", async () => {
  const { targetGuide, serviceRequiresTarget } = await import(
    "../src/features/inbox/source-presets.ts"
  );
  for (const id of ["notion", "figma"] as const) {
    const { default: spec } = await import(`../../src-tauri/declarations/services/${id}.json`, {
      with: { type: "json" },
    });
    const input = spec.ask[0];
    const expected =
      id === "figma"
        ? {
            placeholder: "AbCdEf123456",
            en: "Enter the Figma file key for comments.",
            ko: "댓글을 가져올 Figma 파일 키를 입력해 주세요.",
          }
        : {
            placeholder: "8288c24c-fb91-44bb-a637-c055110f74b5",
            en: "Enter the Notion page or block ID for comments.",
            ko: "댓글을 가져올 Notion 페이지 또는 블록 ID를 입력해 주세요.",
          };
    assert.deepEqual(targetGuide(id), expected);
    assert.deepEqual(targetGuide(id), { placeholder: input.placeholder, ...input.guide });
    assert.ok(serviceRequiresTarget(id));
    const manifest = serviceBundle(id).manifest;
    assert.equal(manifest.service, id);
    const options = buildNotificationConnectorOptions([]);
    const { selectedConnector } = await import("../src/features/inbox/source-presets.ts");
    const selected = selectedConnector(options, `preset:${id}`);
    assert.equal(selected?.bundle.manifest.provider, id);
    assert.deepEqual(JSON.parse(JSON.stringify(selected?.bundle)), serviceBundle(id));
    assert.equal(manifest.actions?.[0].path, spec.does.notifications.path);
    assert.equal(manifest.actions?.[1].path, spec.does.reply.path);
  }
});

test("isolated feeds use declarations and only writable feeds offer replies", () => {
  for (const id of ["slack", "telegram"] as const) {
    const manifest = serviceBundle(id).manifest;
    assert.equal(manifest.service, id);
    assert.equal(manifest.provider, undefined);
    assert.equal(manifest.actions?.length, id === "telegram" ? 1 : 2);
  }
});
