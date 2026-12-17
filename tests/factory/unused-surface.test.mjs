import assert from "node:assert/strict";
import test from "node:test";
import { registeredCommands, unusedSurface } from "../../scripts/unused-surface.mjs";

const main = `generate_handler![
  area::used_command,
  area::forgotten_command,
  last_command
]`;
const check = (kept = {}) =>
  unusedSurface({
    sources: new Map([
      ["/ui/main.tsx", 'import "@/screen"; invoke("used_command"); call("last_command")'],
      ["/ui/screen.tsx", 'export { x } from "./part.ts"'],
      ["/ui/part.ts", ""],
      ["/ui/lost.tsx", 'invoke("forgotten_command")'],
    ]),
    entries: ["/ui/main.tsx"],
    aliases: { "@/": "/ui" },
    screens: ["main.tsx", "screen.tsx", "part.ts", "lost.tsx"].map((name) => ({
      path: `/ui/${name}`,
      name,
    })),
    commands: registeredCommands(main),
    callers: [],
    kept,
  });

test("a command only a lost screen calls is reported with the screen", () => {
  assert.deepEqual(registeredCommands(main), ["used_command", "forgotten_command", "last_command"]);
  assert.deepEqual(check(), ["lost.tsx has no caller", "forgotten_command has no caller"]);
});

test("keeping something needs a reason and ends when it is used again", () => {
  const reason = "Waiting for a product decision.";
  assert.deepEqual(check({ "lost.tsx": reason, forgotten_command: reason }), []);
  assert.equal(check({ "lost.tsx": reason, forgotten_command: "later" }).length, 1);
  assert.match(
    check({ "lost.tsx": reason, forgotten_command: reason, used_command: reason })[0],
    /used_command is used again/,
  );
});
