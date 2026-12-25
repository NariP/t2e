import assert from "node:assert/strict";
import test from "node:test";
import { isOpenablePanel } from "../src/lib/open-panel.ts";
import {
  builtinPanelIds,
  isBuiltinPanel,
  panelCatalog,
  panelTitle,
} from "../src/lib/panel-catalog.ts";
import { slashCommands } from "../src/lib/slash-commands.ts";
import { textFor } from "../src/lib/translation.ts";

test("the agent may open exactly the registered panels marked agent-openable", () => {
  for (const id of builtinPanelIds)
    assert.equal(isOpenablePanel(id), panelCatalog[id].agent, `${id} agent access`);
  assert.deepEqual(
    builtinPanelIds.filter((id) => !panelCatalog[id].agent),
    ["rename", "resume", "compact"],
  );
});

test("every slash command that opens a panel names a registered panel", () => {
  for (const command of slashCommands)
    if ("panel" in command)
      assert.ok(isBuiltinPanel(command.panel), `/${command.name} → ${command.panel}`);
});

test("account-tag panels are registered once with how their account chooser is shown", () => {
  assert.deepEqual(
    Object.fromEntries(
      builtinPanelIds.flatMap((id) => {
        const tag = (panelCatalog[id] as { accountTag?: string }).accountTag;
        return tag ? [[id, tag]] : [];
      }),
    ),
    {
      chrome: "toolbar",
      gmail: "toolbar",
      "google-calendar": "toolbar",
      "vault-import": "toolbar",
      "vault-transfer": "toolbar",
      browser: "own",
      polish: "toolbar",
    },
  );
  for (const id of builtinPanelIds) assert.ok(panelTitle(textFor("ko"), id), `${id} has a title`);
});
