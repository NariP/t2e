import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { connectorText, builtinConnectors as registry } from "../src/lib/connector-text.ts";

for (const language of ["ko", "en"] as const) {
  test(`connector panel displays built-in names and capabilities in ${language}`, async (t) => {
    const view = await renderComponent(t, {
      language,
      setup: 'import { ConnectorPanel } from "./components/connector-panel";',
      component: '<ConnectorPanel org="all" onOpenBrowser={() => {}} onAccounts={() => {}} />',
      invoke: async (command: string) => {
        if (command === "connector_catalog") return registry;
        if (command === "plugin:event|listen") return 1;
        return [];
      },
    });
    await view.find(() => view.doc.body.textContent?.includes("Slack"), "Slack");
    const body = view.doc.body.textContent ?? "";
    assert.ok(body.includes(language === "en" ? "Saved passwords" : "저장된 비밀번호"));
    assert.ok(body.includes(language === "en" ? "Collect mentions and DMs" : "멘션·DM 수집"));
  });

  test(`provider and server catalogs resolve fields and worker names in ${language}`, () => {
    const rows = registry.map((row) => connectorText(row, language));
    for (const row of rows) {
      const labels = [
        row.name,
        ...row.capabilities,
        ...(row.api?.inputFields ?? []).map((field) => field.label),
        ...(row.api?.mediaRoles ?? []).map((role) => role.label),
      ];
      if (language === "en") assert.doesNotMatch(labels.join(" "), /[가-힣]/u);
      else
        assert.deepEqual(
          row,
          registry.find((item) => item.id === row.id),
        );
    }
    assert.equal(
      rows.find((row) => row.id === "oci")?.capabilities[0],
      language === "en" ? "Check profile" : "프로필 확인",
    );
    assert.equal(
      rows.find((row) => row.id === "minimax")?.api?.inputFields?.[0].label,
      language === "en" ? "Video duration (seconds)" : "영상 길이 (초)",
    );
    assert.equal(
      rows.find((row) => row.id === "seedance")?.api?.mediaRoles?.[0].label,
      language === "en" ? "First frame" : "첫 프레임",
    );
  });
}

test("missing translations preserve defaults and custom definitions", () => {
  for (const row of registry) assert.deepEqual(connectorText(row, "ja"), row);
  const custom = { ...registry[0], id: "custom", name: "Custom" };
  assert.deepEqual(connectorText(custom, "en"), custom);
});
