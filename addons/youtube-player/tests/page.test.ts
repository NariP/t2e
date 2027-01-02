import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { setDisplayLanguage } from "../../../desktop-ui/src/lib/error-text.ts";
import { pageRequest } from "../ui/page-request.ts";

type Video = {
  paused: boolean;
  ended: boolean;
  muted: boolean;
  loop: boolean;
  volume: number;
  currentTime: number;
  duration: number;
  dataset: Record<string, string>;
  play: () => Promise<void>;
  pause: () => void;
};
function page(href: string, video: Video | null, links: string[] = []) {
  const styles = new Map<string, { id: string; textContent: string; remove: () => void }>();
  const anchors = links.map((link) => ({
    href: link,
    matches: (selector: string) => selector === "a",
    getAttribute: () => "Sample title",
    textContent: "Sample title",
    querySelector: () => null,
  }));
  const document = {
    title: "Sample video - YouTube",
    head: {
      append: (style: { id: string; textContent: string; remove: () => void }) =>
        styles.set(style.id, style),
    },
    createElement: () => {
      const style = { id: "", textContent: "", remove: () => styles.delete(style.id) };
      return style;
    },
    getElementById: (id: string) => styles.get(id) ?? null,
    querySelector: (selector: string) => (selector === "video" ? video : null),
    querySelectorAll: (selector: string) =>
      selector === "a#video-title" || selector === "a[href]" ? anchors : [],
  };
  const location = { href, pathname: new URL(href).pathname };
  const context = createContext({ document, location, URL, sessionStorage: undefined, window: {} });
  const run = (action: string, value?: number) => {
    const request = pageRequest(action, value);
    const result = runInContext(
      `(()=>{const run=(${request.source}\n);return run(${JSON.stringify(request.input)});})()`,
      context,
    );
    return JSON.parse(JSON.stringify(result ?? null));
  };
  return { run, styles, location };
}
const video = (): Video => {
  const v: Video = {
    paused: true,
    ended: false,
    muted: false,
    loop: false,
    volume: 1,
    currentTime: 12,
    duration: 200,
    dataset: {},
    play: () => {
      v.paused = false;
      return Promise.resolve();
    },
    pause: () => {
      v.paused = true;
    },
  };
  return v;
};
const WATCH = "https://www.youtube.com/watch?v=abcdefghijk";

test("the page script reports and controls the playing video with one self-contained function", () => {
  const v = video();
  const { run } = page(WATCH, v);
  const state = run("state");
  assert.deepEqual(
    {
      ready: state.ready,
      paused: state.paused,
      videoId: state.videoId,
      title: state.title,
      currentTime: state.currentTime,
      duration: state.duration,
      thumbnail: state.thumbnail,
      repeat: state.repeat,
      canNext: state.canNext,
    },
    {
      ready: true,
      paused: true,
      videoId: "abcdefghijk",
      title: "Sample video",
      currentTime: 12,
      duration: 200,
      thumbnail: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
      repeat: "off",
      canNext: false,
    },
  );
  assert.equal(run("play").paused, false);
  assert.equal(run("pause").paused, true);
  assert.equal(run("seek", 500).currentTime, 200);
  assert.equal(run("seek", 30).currentTime, 30);
  assert.equal(run("volume", 0.25).volume, 0.25);
  assert.equal(run("mute").muted, true);
  assert.equal(run("repeat").repeat, "one");
  assert.equal(v.loop, true);
});

test("without a video the page is not ready, and moving past a single video is refused", () => {
  assert.deepEqual(page(WATCH, null).run("state"), { ready: false });
  assert.match(page(WATCH, video()).run("next").error, /이동할 영상이 없어요/);
  assert.match(page(WATCH, video()).run("shuffle").error, /셔플/);
});

test("video-only view adds and removes its style, and unknown or out-of-range requests never reach the page", () => {
  const { run, styles } = page(WATCH, video());
  assert.deepEqual(run("video_view", 1), { visible: true });
  assert.match(styles.get("t2e-video-view")?.textContent ?? "", /#movie_player/);
  assert.deepEqual(run("video_view", 0), { visible: false });
  assert.equal(styles.size, 0);
  assert.throws(() => pageRequest("eval"), /지원하지 않는/);
  assert.throws(() => pageRequest("volume", 2), /음량/);
  assert.throws(() => pageRequest("seek", -1), /재생 위치/);
  assert.equal(pageRequest("play").exclusive, true);
  assert.equal(pageRequest("state").exclusive, false);
});

test("search results are read as tracks, and a results page starts its first video on request", () => {
  const results = "https://www.youtube.com/results?search_query=tea";
  const found = page(results, null, [WATCH, WATCH, "https://example.com/watch?v=abcdefghijk"]);
  const catalog = found.run("catalog");
  assert.equal(catalog.url, results);
  assert.deepEqual(catalog.items, [
    {
      id: "abcdefghijk",
      title: "Sample title",
      url: WATCH,
      thumbnail: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
      channel: "",
      duration: "",
    },
  ]);
  assert.deepEqual(found.run("search_play"), { ready: false, navigated: true });
  assert.equal(found.location.href, WATCH);
});

test("page feedback uses the display language", () => {
  try {
    setDisplayLanguage("en");
    assert.equal(
      page(WATCH, video()).run("shuffle").error,
      "Open a playlist before using shuffle.",
    );
  } finally {
    setDisplayLanguage("ko");
  }
});
