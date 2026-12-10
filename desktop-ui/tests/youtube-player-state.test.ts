import assert from "node:assert/strict";
import { test } from "node:test";
import {
  publishYoutubePlayer,
  readYoutubePlayer,
  removeYoutubePlayer,
  subscribeYoutubePlayer,
} from "../src/lib/youtube-player-state.ts";
test("header uses the same player and account switching cannot retain an old controller", () => {
  const owner = Symbol();
  const newOwner = Symbol();
  const actions: string[] = [];
  let updates = 0;
  const unsubscribe = subscribeYoutubePlayer(() => updates++);
  publishYoutubePlayer("hobby", {
    owner,
    player: { ready: true, title: "A" },
    accountName: "one",
    canPlay: true,
    busy: false,
    control: (a) => actions.push(a),
  });
  readYoutubePlayer("hobby")!.control("pause");
  assert.deepEqual(actions, ["pause"]);
  assert.equal(readYoutubePlayer("globex"), undefined);
  publishYoutubePlayer("hobby", {
    owner: newOwner,
    player: { ready: true, title: "B" },
    accountName: "two",
    canPlay: true,
    busy: false,
    control: () => {},
  });
  removeYoutubePlayer("hobby", owner);
  assert.equal(readYoutubePlayer("hobby")?.accountName, "two");
  removeYoutubePlayer("hobby", newOwner);
  assert.equal(readYoutubePlayer("hobby"), undefined);
  assert.equal(updates, 3);
  unsubscribe();
});

test("header follows playing account across tags and retains it on pause", async () => {
  const { readNowPlayingYoutubePlayer } = await import("../src/lib/youtube-player-state.ts");
  const hobby = Symbol("hobby");
  const shared = Symbol("shared");
  const calls: string[] = [];
  const state = (owner: symbol, title: string, paused: boolean) => ({
    owner,
    player: { ready: true, title, paused },
    accountName: title,
    canPlay: true,
    busy: false,
    control: (a: string) => calls.push(`${title}:${a}`),
  });
  publishYoutubePlayer("shared", state(shared, "shared", true));
  publishYoutubePlayer("hobby", state(hobby, "hobby", false));
  assert.equal(readNowPlayingYoutubePlayer("shared")?.accountName, "hobby");
  readNowPlayingYoutubePlayer("shared")?.control("pause");
  assert.deepEqual(calls, ["hobby:pause"]);
  publishYoutubePlayer("hobby", state(hobby, "hobby", true));
  assert.equal(readNowPlayingYoutubePlayer("shared")?.accountName, "hobby");
  publishYoutubePlayer("shared", state(shared, "shared", false));
  assert.equal(readNowPlayingYoutubePlayer("hobby")?.accountName, "shared");
  publishYoutubePlayer("hobby", state(hobby, "hobby", false));
  assert.equal(readNowPlayingYoutubePlayer("shared")?.accountName, "hobby");
  publishYoutubePlayer("shared", state(shared, "shared", false));
  assert.equal(readNowPlayingYoutubePlayer("shared")?.accountName, "hobby");
  removeYoutubePlayer("hobby", hobby);
  removeYoutubePlayer("shared", shared);
  assert.equal(readNowPlayingYoutubePlayer("all"), undefined);
});
