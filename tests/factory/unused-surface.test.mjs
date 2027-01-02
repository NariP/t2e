import assert from "node:assert/strict";
import test from "node:test";
import { registeredCommands, unusedSurface } from "../../scripts/unused-surface.mjs";

const main = `generate_handler![
  area::used_command,
  area::forgotten_command,
  last_command
]`;
const outside = {
  "src-tauri/native/Pet.swift": 'send("forgotten_command")',
  "src-tauri/native/Panel.swift": "load(lost)",
  "src-tauri/native/Other.swift": "nothing here",
  "tests/desktop/pet.test.mjs": 'invoke("forgotten_command")',
};
const check = (kept = {}) =>
  unusedSurface({
    read: (path) => outside[path],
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
    kept,
  });

test("a command only a lost screen calls is reported with the screen", () => {
  assert.deepEqual(registeredCommands(main), ["used_command", "forgotten_command", "last_command"]);
  assert.deepEqual(check(), ["lost.tsx has no caller", "forgotten_command has no caller"]);
});

test("keeping something names the file that calls it, and that file has to mention it", () => {
  const pet = "src-tauri/native/Pet.swift";
  const kept = { "lost.tsx": "src-tauri/native/Panel.swift", forgotten_command: pet };
  assert.deepEqual(check(kept), []);
  assert.match(
    check({ ...kept, forgotten_command: "Called by the native pet window." })[0],
    /forgotten_command needs the file that calls it/u,
  );
  assert.match(
    check({ ...kept, forgotten_command: "src-tauri/native/Other.swift" })[0],
    /forgotten_command: src-tauri\/native\/Other\.swift does not mention it/u,
  );
  assert.match(
    check({ ...kept, forgotten_command: "tests/desktop/pet.test.mjs" })[0],
    /forgotten_command: a test does not keep product code/u,
  );
  assert.match(check({ ...kept, used_command: pet })[0], /used_command is used again/u);
});
