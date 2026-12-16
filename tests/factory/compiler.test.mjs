import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { compileReact } from "../../scripts/react-compiler.mjs";
test("the compiler records successful components and names the component whose props were mutated", async () => {
  const safe = await compileReact(
    "src/Greeting.tsx",
    "export function Greeting({name}){return <p>{name}</p>}",
  );
  assert.equal(safe.compiled, 1);
  assert.equal(safe.skipped.length, 0);
  assert.match(safe.code, /compiler-runtime/);
  const broken = await compileReact(
    "src/Broken.tsx",
    "export function Broken({record}){record.text='overwrite';return <p>{record.text}</p>}",
  );
  assert.equal(broken.compiled, 0);
  assert.ok(broken.skipped.some((v) => v.file === "src/Broken.tsx" && v.line === 1));
});

test("the remote app compiles without skipping any component", async () => {
  const file = "desktop-ui/src/components/remote-app.tsx";
  const result = await compileReact(file, await readFile(file, "utf8"));
  assert.equal(result.skipped.length, 0, JSON.stringify(result.skipped));
  assert.ok(result.compiled > 0);
});
