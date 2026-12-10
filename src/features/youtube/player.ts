export type Track = { id: string; title: string };
export type Collection = {
  id: string;
  name: string;
  remote: string | null;
  profile: string | null;
  tracks: Track[];
};
export type Playback = { title: string; tracks: Track[]; index: number; remote: string | null };
const validVideo = /^[\w-]{11}$/;
const validList = /^[\w-]{1,160}$/;
export function videoId(raw: string) {
  if (validVideo.test(raw)) return raw;
  try {
    const link = new URL(raw);
    if (link.protocol !== "https:" || link.username || link.password || link.port) return null;
    let id: string | null = null;
    if (link.hostname === "youtu.be") id = link.pathname.slice(1);
    if (["www.youtube.com", "youtube.com", "music.youtube.com"].includes(link.hostname))
      id = link.searchParams.get("v");
    return id && validVideo.test(id) ? id : null;
  } catch {
    return null;
  }
}
export function embedSource(state: Playback) {
  const url = new URL("https://www.youtube-nocookie.com");
  if (state.remote && validList.test(state.remote)) {
    url.pathname = "/embed/videoseries";
    url.searchParams.set("list", state.remote);
  } else {
    const id = state.tracks[state.index]?.id;
    if (!id || !validVideo.test(id)) return null;
    url.pathname = `/embed/${id}`;
  }
  url.searchParams.set("enablejsapi", "1");
  url.searchParams.set("autoplay", "1");
  return url.href;
}
