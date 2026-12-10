() => {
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
};
