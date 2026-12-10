import assert from "node:assert/strict";
import test from "node:test";
import { filterSlash, recognizedSlash, slashCommands } from "../../src/features/workspace/slash.ts";
test("37 inherited commands and storage; unknown commands and arguments belong to the runner", () => {
  const original =
    "simulator mcp deployments terminal chrome gmail key rename resume status compact remote-control browser usage memory changes artifacts review skills agents media polish weather youtube settings projects todo journal create connectors routines inbox new model effort attach help".split(
      " ",
    );
  assert.deepEqual(new Set(slashCommands.map((c) => c.name)), new Set([...original, "storage"]));
  assert.equal(slashCommands.length, 38);
  for (const name of original) assert.equal(recognizedSlash(`/${name}`)?.name, name);
  assert.equal(recognizedSlash("/storage")?.name, "storage");
  assert.equal(recognizedSlash("/chatgpt"), undefined);
  assert.equal(recognizedSlash("/custom-skill run"), undefined);
  assert.deepEqual(
    filterSlash("/stor").map((c) => c.name),
    ["storage"],
  );
});
