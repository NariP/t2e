(action, video, modes) => {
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
        "재생목록을 확인하지 못했어요. 전체 재생목록 주소와 이 계정의 접근 권한을 확인해 주세요.",
    };
  }
  const autoplay = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
  if (autoplay) autoplay.click();
  const canPrevious = !!list && (index > 0 || (modes.repeat === "all" && unique.length > 1));
  const canNext =
    !!list && (index < unique.length - 1 || (modes.repeat === "all" && unique.length > 1));
  if (action === "next" || action === "previous") {
    if (!(action === "next" ? canNext : canPrevious))
      return { error: "재생목록 안에 이동할 영상이 없어요." };
    const target = (index + (action === "next" ? 1 : -1) + unique.length) % unique.length;
    video.pause();
    location.href = unique[target].href;
    return { ready: false, navigated: true };
  }
  return { canPrevious, canNext };
};
