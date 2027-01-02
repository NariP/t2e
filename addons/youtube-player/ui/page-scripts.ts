import type { Text } from "../../../desktop-ui/src/lib/translation.ts";
const catalog = String.raw`() => {
  const rows = Array.from(
    document.querySelectorAll(
      "ytd-video-renderer,ytd-playlist-video-renderer,ytm-video-with-context-renderer,ytd-playlist-panel-video-renderer,yt-lockup-view-model",
    ),
  );
  const candidates = rows.length ? rows : Array.from(document.querySelectorAll("a#video-title"));
  const items = [];
  for (const row of candidates) {
    const a = row.matches("a")
      ? row
      : row.querySelector(
          'a#video-title,a.yt-lockup-metadata-view-model__title,a#wc-endpoint,a[href*="/watch?v="]',
        );
    if (!a) continue;
    let url;
    try {
      url = new URL(a.href, location.href);
    } catch {
      continue;
    }
    const id = url.searchParams.get("v");
    if (
      !["www.youtube.com", "youtube.com", "music.youtube.com"].includes(url.hostname) ||
      url.pathname !== "/watch" ||
      !/^[-\w]{11}$/.test(id || "") ||
      items.some((x) => x.id === id)
    )
      continue;
    if (location.pathname === "/results" && url.searchParams.has("list")) continue;
    const title = (
      row.querySelector("#video-title,.yt-lockup-metadata-view-model__title")?.textContent ||
      a.getAttribute("title") ||
      a.textContent ||
      ""
    ).trim();
    if (!title) continue;
    items.push({
      id,
      title,
      url: "https://www.youtube.com/watch?v=" + id,
      thumbnail: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg",
      channel: (row.querySelector("#channel-name")?.textContent || "").trim(),
      duration: (
        row.querySelector("ytd-thumbnail-overlay-time-status-renderer")?.textContent || ""
      ).trim(),
    });
    if (items.length >= (location.pathname === "/results" ? 20 : 1000)) break;
  }
  return { url: location.href, items, ready: items.length > 0 };
}`;

const search = String.raw`() => {
  if (!["/playlist", "/results"].includes(location.pathname)) return null;
  const list = new URL(location.href).searchParams.get("list");
  const links = Array.from(document.querySelectorAll("a[href]"))
    .map((a) => {
      try {
        return new URL(a.href, location.href);
      } catch {
        return null;
      }
    })
    .filter(
      (u) =>
        u &&
        ["www.youtube.com", "youtube.com"].includes(u.hostname) &&
        u.pathname === "/watch" &&
        /^[\w-]{11}$/.test(u.searchParams.get("v") || "") &&
        (location.pathname !== "/playlist" || (list && u.searchParams.get("list") === list)),
    );
  const target =
    location.pathname === "/playlist"
      ? links.find((u) => u.searchParams.get("index") === "1") || links[0]
      : links[0];
  if (target) {
    location.href = target.href;
    return { ready: false, navigated: true };
  }
  return { ready: false };
}`;

const modes = String.raw`(action, video) => {
  const panel = document.querySelector("ytd-playlist-panel-renderer, ytm-playlist-panel-renderer");
  const buttons = Array.from((panel || document).querySelectorAll("button[aria-label]"));
  const label = (b) => b?.getAttribute("aria-label") || "";
  const states = {
    "재생목록 연속 재생": "off",
    "동영상 연속 재생": "all",
    "연속 재생 사용 중지": "one",
    "Loop playlist": "off",
    "Loop video": "all",
    "Turn off loop": "one",
  };
  const loop = buttons.find((b) => label(b) in states);
  const shuffle = buttons.find((b) => /^(재생목록 셔플|Shuffle playlist)$/.test(label(b)));
  const pressed = (el) => el?.getAttribute("aria-pressed") === "true";
  const usable = (el) => !!el && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const playlist = new URL(location.href).searchParams.has("list");
  const preferenceKey = "t2e.youtube.repeat";
  let preferred = "all";
  try {
    const saved = sessionStorage.getItem(preferenceKey);
    if (["off", "all", "one"].includes(saved)) preferred = saved;
  } catch {}
  const listId = new URL(location.href).searchParams.get("list");
  if (playlist && usable(loop) && window.__t2eRepeatList !== listId && action !== "repeat") {
    if (states[label(loop)] !== preferred) loop.click();
    if (states[label(loop)] === preferred) window.__t2eRepeatList = listId;
  }
  if (action === "repeat") {
    if (playlist && usable(loop)) {
      video.loop = false;
      const next = { off: "all", all: "one", one: "off" }[states[label(loop)]];
      loop.click();
      window.__t2eRepeatList = listId;
      try {
        sessionStorage.setItem(preferenceKey, next);
      } catch {}
    } else video.loop = !video.loop;
  }
  if (action === "shuffle") {
    if (!playlist || !usable(shuffle))
      return { error: SHUFFLE_ERROR };
    shuffle.click();
  }
  return {
    repeat: video.loop ? "one" : playlist && loop ? states[label(loop)] : "off",
    shuffle: playlist && pressed(shuffle),
    canRepeatAll: playlist && usable(loop),
    canShuffle: playlist && usable(shuffle),
  };
}`;

const queue = String.raw`(action, video, modes) => {
  const url = new URL(location.href);
  const list = url.searchParams.get("list");
  const panel = document.querySelector("ytd-playlist-panel-renderer, ytm-playlist-panel-renderer");
  const items = Array.from((panel || document).querySelectorAll("a[href]"))
    .map((a) => {
      try {
        return new URL(a.href, location.href);
      } catch {
        return null;
      }
    })
    .filter(
      (u) =>
        u &&
        u.hostname === "www.youtube.com" &&
        u.pathname === "/watch" &&
        u.searchParams.get("list") === list,
    );
  const unique = items.filter(
    (u, i) =>
      items.findIndex(
        (x) =>
          x.searchParams.get("v") === u.searchParams.get("v") &&
          x.searchParams.get("index") === u.searchParams.get("index"),
      ) === i,
  );
  const current = unique.findIndex(
    (u) =>
      u.searchParams.get("v") === url.searchParams.get("v") &&
      (!url.searchParams.has("index") ||
        u.searchParams.get("index") === url.searchParams.get("index")),
  );
  const index =
    current >= 0
      ? current
      : unique.findIndex((u) => u.searchParams.get("v") === url.searchParams.get("v"));
  if (list && index < 0) {
    video.pause();
    const expand = document.querySelector(
      'button[aria-label="펼치기"], button[aria-label="Expand"]',
    );
    if (expand) {
      expand.click();
      return { ready: false, navigated: true };
    }
    if (action === "state" || action === "search_play")
      return { ready: false, canPrevious: false, canNext: false };
    return {
      ready: false,
      error:
        LIST_ERROR,
    };
  }
  const autoplay = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
  if (autoplay) autoplay.click();
  const canPrevious = !!list && (index > 0 || (modes.repeat === "all" && unique.length > 1));
  const canNext =
    !!list && (index < unique.length - 1 || (modes.repeat === "all" && unique.length > 1));
  if (action === "next" || action === "previous") {
    if (!(action === "next" ? canNext : canPrevious))
      return { error: SKIP_ERROR };
    const target = (index + (action === "next" ? 1 : -1) + unique.length) % unique.length;
    video.pause();
    location.href = unique[target].href;
    return { ready: false, navigated: true };
  }
  return { canPrevious, canNext };
}`;

const videoOnly =
  "body *{visibility:hidden!important} #movie_player,#movie_player *{visibility:visible!important} #movie_player{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;z-index:2147483000!important;background:#000!important} #movie_player .html5-video-container{position:absolute!important;inset:0!important;width:100%!important;height:100%!important} #movie_player video{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:contain!important} html,body{overflow:hidden!important}";

const control = String.raw`(input) => {
  const action = input.action;
  const value = input.value;
  if (action === "video_view") {
    const id = "t2e-video-view";
    if (value === 1) {
      let style = document.getElementById(id);
      if (!style) {
        style = document.createElement("style");
        style.id = id;
        document.head.append(style);
      }
      style.textContent = input.videoOnly;
    } else document.getElementById(id)?.remove();
    return { visible: value === 1 };
  }
  if (action === "catalog") return (CATALOG)();
  if (action === "search_play") {
    const found = (SEARCH)();
    if (found) return found;
  }
  const v = document.querySelector("video");
  if (!v) return { ready: false };
  const modes = (MODES)(action, v);
  if (modes.error) return { ready: true, error: modes.error };
  const queue = (QUEUE)(action, v, modes);
  if (queue.error || queue.navigated) return queue;
  if (action === "play" || action === "search_play")
    v.play().catch(() => {
      v.dataset.t2ePlayError = "blocked";
    });
  else if (action === "pause") {
    v.pause();
    delete v.dataset.t2ePlayError;
  } else if (action === "volume") {
    v.volume = value;
    v.muted = false;
  } else if (action === "seek") {
    if (Number.isFinite(v.duration)) v.currentTime = Math.min(value, v.duration);
  } else if (action === "mute") v.muted = !v.muted;
  const data = document.querySelector("#movie_player")?.getVideoData?.();
  const videoId = data?.video_id || new URL(location.href).searchParams.get("v");
  const title =
    data?.title ||
    (document.querySelector("h1.ytd-watch-metadata")?.textContent || document.title)
      .trim()
      .replace(/ - YouTube$/, "");
  const thumbnail =
    videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId)
      ? "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"
      : "";
  return {
    ...modes,
    ...queue,
    ready: true,
    paused: v.paused,
    ended: v.ended,
    videoId,
    muted: v.muted,
    title,
    thumbnail,
    currentTime: v.currentTime,
    duration: Number.isFinite(v.duration) ? v.duration : 0,
    volume: v.volume,
    error: v.dataset.t2ePlayError ? PLAY_ERROR : undefined,
  };
}`;

export const VIDEO_ONLY = videoOnly;
export const controlScript = (t: Text) =>
  control
    .replace("(CATALOG)", () => `(${catalog})`)
    .replace("(SEARCH)", () => `(${search})`)
    .replace("(MODES)", () => `(${modes})`)
    .replace("(QUEUE)", () => `(${queue})`)
    .replace("SHUFFLE_ERROR", () =>
      JSON.stringify(
        t("Open a playlist before using shuffle.", "재생목록을 연 뒤 셔플을 사용할 수 있어요."),
      ),
    )
    .replace("LIST_ERROR", () =>
      JSON.stringify(
        t(
          "The playlist could not be loaded. Check the full playlist URL and this account’s access.",
          "재생목록을 확인하지 못했어요. 전체 재생목록 주소와 이 계정의 접근 권한을 확인해 주세요.",
        ),
      ),
    )
    .replace("SKIP_ERROR", () =>
      JSON.stringify(
        t(
          "There are no videos to skip to in this playlist.",
          "재생목록 안에 이동할 영상이 없어요.",
        ),
      ),
    )
    .replace("PLAY_ERROR", () =>
      JSON.stringify(
        t("Press play on the YouTube page.", "YouTube 화면에서 재생 버튼을 눌러 주세요."),
      ),
    );
