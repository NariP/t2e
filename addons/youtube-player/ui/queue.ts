export type YoutubeTrack = {
  id: string;
  title: string;
  url: string;
  thumbnail?: string;
  channel?: string;
  duration?: string;
};
export function youtubeQueue(
  tracks: YoutubeTrack[],
  selected: string,
  shuffle: boolean,
  random = Math.random,
) {
  const unique = tracks.filter(
    (t, i) => /^[\w-]{11}$/.test(t.id) && tracks.findIndex((x) => x.id === t.id) === i,
  );
  const index = unique.findIndex((t) => t.id === selected);
  const first = unique[index];
  if (!first) return [];
  const rest = shuffle
    ? unique.filter((t) => t.id !== selected)
    : [...unique.slice(index + 1), ...unique.slice(0, index)];
  if (shuffle)
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const a = rest[i];
      const b = rest[j];
      if (a && b) {
        rest[i] = b;
        rest[j] = a;
      }
    }
  return [first, ...rest];
}

export function sameYoutubeCatalog(actual: string, requested: string) {
  try {
    const a = new URL(actual);
    const b = new URL(requested);
    const key = b.pathname === "/results" ? "search_query" : "list";
    return (
      ["youtube.com", "www.youtube.com", "music.youtube.com"].includes(a.hostname) &&
      a.pathname === b.pathname &&
      a.searchParams.get(key) === b.searchParams.get(key)
    );
  } catch {
    return false;
  }
}
