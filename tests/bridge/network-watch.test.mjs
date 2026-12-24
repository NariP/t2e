import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OFFLINE,
  ONLINE,
  endpoint,
  watchNetwork,
} from "../../integrations/agent-bridge/network-watch.ts";

function fixture() {
  let time = 0;
  let tick = () => {};
  const world = { up: true, working: false, checks: 0, events: [], stops: 0, ticking: true };
  const watch = watchNetwork(
    {
      isUp: async () => {
        world.checks += 1;
        return world.up;
      },
      isWorking: () => world.working,
      emit: (event) => world.events.push(event.detail),
      giveUp: () => {
        world.stops += 1;
      },
    },
    {
      now: () => time,
      every: (_, run) => {
        tick = run;
        return () => {
          world.ticking = false;
        };
      },
    },
  );
  const pass = async (seconds) => {
    for (let left = seconds; left > 0; left -= 2) {
      time += 2000;
      if (world.ticking) tick();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { world, watch, pass };
}

test("a quiet run with a working connection is left alone", async () => {
  const { world, pass } = fixture();
  await pass(120);
  assert.ok(world.checks > 0);
  assert.deepEqual([world.events, world.stops], [[], 0]);
});

test("a lost connection is told once and ends the run after thirty seconds", async () => {
  const { world, pass } = fixture();
  world.up = false;
  await pass(4);
  assert.deepEqual(world.events, [OFFLINE]);
  await pass(28);
  assert.equal(world.stops, 0);
  await pass(2);
  assert.equal(world.stops, 1);
  await pass(60);
  assert.deepEqual([world.events, world.stops], [[OFFLINE], 1]);
});

test("a connection that returns clears the notice and starts the count again", async () => {
  const { world, watch, pass } = fixture();
  world.up = false;
  await pass(20);
  world.up = true;
  await pass(2);
  assert.deepEqual(world.events, [OFFLINE, ONLINE]);
  world.up = false;
  await pass(20);
  assert.equal(world.stops, 0);
  watch.heard();
  assert.deepEqual(world.events, [OFFLINE, ONLINE, OFFLINE, ONLINE]);
  await pass(20);
  assert.equal(world.stops, 0);
});

test("the network is not checked while a tool or a question is open, or after the end", async () => {
  const { world, watch, pass } = fixture();
  world.up = false;
  world.working = true;
  await pass(90);
  assert.equal(world.checks, 0);
  world.working = false;
  watch.stop();
  await pass(90);
  assert.deepEqual([world.checks, world.events, world.stops], [0, [], 0]);
});

test("a proxy is what has to be reachable when one is set", () => {
  assert.deepEqual(endpoint("model.test", {}), { host: "model.test", port: 443 });
  assert.deepEqual(endpoint("model.test", { HTTPS_PROXY: "http://proxy.test:3128" }), {
    host: "proxy.test",
    port: 3128,
  });
  assert.deepEqual(endpoint("model.test", { https_proxy: "http://proxy.test" }), {
    host: "proxy.test",
    port: 80,
  });
  assert.deepEqual(endpoint("model.test", { ALL_PROXY: "not a url" }), {
    host: "model.test",
    port: 443,
  });
});
