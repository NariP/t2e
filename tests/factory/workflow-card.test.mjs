import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
test("workflow cards and slash entry are wired to the same device-scoped workflow command", async () => {
  const cards = await read("../../desktop-ui/src/components/chat-blocks/cards.tsx");
  assert.match(cards, /card\(\s*"t2e-workflow"/u);
  const slash = await read("../../desktop-ui/src/lib/slash-commands.ts");
  assert.match(slash, /name: "workflow"/u);
  const phone = await read("../../src-tauri/src/remote/rpc/cards.rs");
  assert.match(await read("../../src-tauri/src/remote/rpc.rs"), /"workflow_card"/u);
  assert.match(phone, /self\.session\(thread\)/u);
});
