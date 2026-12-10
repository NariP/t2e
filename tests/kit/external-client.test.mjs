import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
test("remote clients pair independently and send only explicitly selected commands over their private origin", async (t) => {
  const { pair, call, load } = await import("../../integrations/remote-client/client.mjs");
  const dir = await mkdtemp(join(tmpdir(), "t2e-client-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sent = [];
  const secret = "a".repeat(64);
  const transport = async (url, opts) => {
    sent.push({ url, opts });
    assert.equal(opts.redirect, "error");
    return new Response(
      JSON.stringify(url.endsWith("/api/pair") ? { paired: true } : { items: ["fixture"] }),
      { headers: { "set-cookie": `t2e_phone=${secret}; Path=/api; HttpOnly; Secure` } },
    );
  };
  for (const name of ["Laptop", "Server"]) {
    const path = join(dir, name);
    await pair(path, "https://mac.example.ts.net:8443", "123456abcdef", name, transport);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await load(path)).origin, "https://mac.example.ts.net:8443");
    const result = await call(path, { kind: "read", id: "thread" }, transport);
    assert.deepEqual(result, { items: ["fixture"] });
    assert.ok(sent.at(-1).opts.headers.cookie.endsWith(secret));
    assert.equal(sent.at(-1).opts.headers.origin, "https://mac.example.ts.net:8443");
  }
  for (const bad of [
    "http://mac.example.ts.net",
    "https://mac.example.ts.net.attacker.invalid",
    "https://user:secret@mac.example.ts.net",
    "https://mac.example.ts.net/x",
  ]) {
    await assert.rejects(pair(join(dir, "bad"), bad, "123456abcdef", "other", transport));
  }
  assert.equal(sent.length, 4);
  assert.ok((await readFile(join(dir, "Laptop"), "utf8")).includes(secret));
});
