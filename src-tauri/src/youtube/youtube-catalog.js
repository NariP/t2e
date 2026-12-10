() => {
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
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      channel: (row.querySelector("#channel-name")?.textContent || "").trim(),
      duration: (
        row.querySelector("ytd-thumbnail-overlay-time-status-renderer")?.textContent || ""
      ).trim(),
    });
    if (items.length >= (location.pathname === "/results" ? 20 : 1000)) break;
  }
  return { url: location.href, items, ready: items.length > 0 };
};
