import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("the Node test transport admits its own loopback fixture and records swallowed unmocked requests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "fixture-transport-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = async (name, source) => {
    const file = join(dir, `${name}.mjs`);
    await writeFile(file, source);
    return spawnSync(
      process.execPath,
      ["--import", resolve("tests/fixtures/network-guard.mjs"), "--test", file],
      { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } },
    );
  };
  const good = await run(
    "fixture",
    `
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

test('a local substitute', async (t) => {
  const server = createServer((_request, response) => response.end('fixture'));
  await new Promise((ready, fail) => server.once('error', fail).listen(0, '127.0.0.1', ready));
  t.after(() => new Promise((done) => server.close(done)));
  const response = await fetch('http://127.0.0.1:' + server.address().port);
  assert.equal(await response.text(), 'fixture');
});
`,
  );
  assert.equal(good.status, 0, good.stderr + good.stdout);
  const blocked = await run(
    "unmocked",
    `
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import test from 'node:test';

test('catches its own rejection', () => {
  let lookups = 0;
  function lookup() {
    lookups++;
    throw Error('unexpected DNS');
  }
  assert.throws(() => connect({ host: 'model.fixture.invalid', port: 443, lookup }), /Unmocked/);
  assert.throws(() => connect(7, '127.0.0.1'), /Unmocked/);
  assert.equal(lookups, 0);
});
`,
  );
  assert.equal(blocked.status, 1);
  assert.match(
    blocked.stdout + blocked.stderr,
    /Unmocked test transport.*model\.fixture\.invalid:443/s,
  );
  assert.match(blocked.stdout + blocked.stderr, /127\.0\.0\.1:7/);
});

test("children started with the guarded environment are blocked and recorded, and proxied requests reach only the local sink", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "fixture-children-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "children.mjs");
  await writeFile(
    file,
    `
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import test from 'node:test';
import { childNetworkEnv } from ${JSON.stringify(resolve("tests/fixtures/network-guard.mjs"))};

test('a child and a proxy client both try to leave', async () => {
  const env = childNetworkEnv();
  assert.equal(env.T2E_NETWORK_GUARD, 'child');
  assert.match(env.NO_PROXY, /127\\.0\\.0\\.1/);
  const child = spawnSync(process.execPath, ['-e', "require('node:net').connect(443, 'model.fixture.invalid')"], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /Unmocked test transport: model\\.fixture\\.invalid:443/);
  const proxy = new URL(env.HTTPS_PROXY);
  const status = await new Promise((done, fail) => {
    request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: 'api.fixture.invalid:443' })
      .on('connect', (response, socket) => { socket.destroy(); done(response.statusCode); })
      .on('error', fail)
      .end();
  });
  assert.equal(status, 403);
});
`,
  );
  const run = spawnSync(
    process.execPath,
    ["--import", resolve("tests/fixtures/network-guard.mjs"), "--test", file],
    { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } },
  );
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /✔ a child and a proxy client both try to leave/);
  assert.match(
    run.stdout + run.stderr,
    /Unmocked test transport: .*proxy CONNECT api\.fixture\.invalid:443.*child \d+ model\.fixture\.invalid:443/s,
  );
});
