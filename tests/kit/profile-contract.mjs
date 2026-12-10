import assert from "node:assert/strict";
import { readSync, writeSync } from "node:fs";
import { endianness } from "node:os";
import { createProfileClient } from "../../integrations/chrome-extension/client.mjs";

function bytes(length) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const size = readSync(0, buffer, offset, length - offset, null);
    if (!size) throw Error("Native host closed before replying");
    offset += size;
  }
  return buffer;
}
function exchange(instance, request) {
  const body = Buffer.from(JSON.stringify({ instance, request }));
  const size = Buffer.alloc(4);
  if (endianness() === "LE") size.writeUInt32LE(body.length);
  else size.writeUInt32BE(body.length);
  writeSync(1, Buffer.concat([size, body]));
  const header = bytes(4);
  const length = endianness() === "LE" ? header.readUInt32LE() : header.readUInt32BE();
  assert.ok(length <= 16384);
  return JSON.parse(bytes(length).toString("utf8"));
}
function makeProfile(instance) {
  const state = {};
  const client = createProfileClient({
    read: async () => ({ ...state }),
    write: async (delta) => {
      Object.assign(state, delta);
    },
    send: async (host, request) => {
      assert.equal(host, "app.t2e.browser");
      return exchange(instance, request);
    },
  });
  return { client, state };
}
const [a, b] = ["a", "b"].map(makeProfile);
await a.client.pair(process.argv[2]);
await b.client.pair(process.argv[3]);
assert.equal(
  exchange("a", {
    action: "shareTab",
    protocol: 1,
    token: b.state.token,
    origin: "https://rose.invalid",
  }).ok,
  false,
);
assert.equal(
  exchange("b", {
    action: "shareTab",
    protocol: 1,
    token: a.state.token,
    origin: "https://mint.invalid",
  }).ok,
  false,
);
assert.equal((await a.client.shareTab("https://mint.invalid/path")).origin, "https://mint.invalid");
assert.equal((await b.client.shareTab("https://rose.invalid/path")).origin, "https://rose.invalid");
await a.client.pause();
assert.equal(await a.client.status(), "paused");
assert.equal(await b.client.status(), "paired");
await a.client.resume();
await a.client.revoke();
assert.equal(await b.client.status(), "paired");
