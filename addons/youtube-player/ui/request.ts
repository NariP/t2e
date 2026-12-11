import { signals } from "../../../desktop-ui/src/lib/signals.ts";

export const ADDON_KEY = "youtube-player";
export type YoutubeRequest = {
  action: "open" | "search" | "play" | "pause" | "next" | "mute";
  query?: string;
  autoplay?: boolean;
};
const pending = new Map<string, YoutubeRequest>();
export function queueYoutube(org: string, request: YoutubeRequest) {
  pending.set(org, request);
  signals.addonRequest.send(ADDON_KEY);
}
export function takeYoutube(org: string) {
  const request = pending.get(org);
  pending.delete(org);
  return request;
}
export function parseYoutube(text: string): YoutubeRequest | null {
  const raw = text.trim().replace(/^티투이(?:야)?[,\s]*/, "");
  if (!/^(유튜브|youtube)(?:\s|$)/i.test(raw)) return null;
  const query = raw.replace(/^(유튜브|youtube)\s*/i, "").trim();
  if (/^(꺼|끄|멈춰|정지|일시정지)/.test(query)) return { action: "pause" };
  if (/^(다음\s*(곡|영상)|넘겨)/.test(query)) return { action: "next" };
  if (/^음소거/.test(query)) return { action: "mute" };
  if (/^(재생|다시\s*틀어|켜줘|켜)$/.test(query)) return { action: "play" };
  const cleaned = query
    .replace(
      /(?:을|를)?\s*(?:검색해서|찾아서|검색해|검색|틀어줘|틀어|켜줘|켜|재생해줘|재생해)(?:\s*(?:틀어줘|켜줘|해줘))?[.!?]*$/,
      "",
    )
    .trim();
  return cleaned
    ? { action: "search", query: cleaned, autoplay: /틀어|켜줘|재생/.test(query) }
    : { action: "open" };
}
export function claim(text: string, org: string) {
  const request = parseYoutube(text);
  if (!request) return false;
  queueYoutube(org, request);
  return true;
}
