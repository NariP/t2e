import { signals } from "../../../desktop-ui/src/lib/signals.ts";
import lists from "./recognition.json" with { type: "json" };
function terms(key: keyof typeof lists) {
  const { ko, en } = lists[key];
  return [...ko, ...en].join("|");
}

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
const WAKE_NAMES = new RegExp(String.raw`^(?:${terms("wake_names")})[,\s]*`);
const PLAYER_START = new RegExp(String.raw`^(${terms("player_names")})(?:\s|$)`, "i");
const PLAYER_PREFIX = new RegExp(String.raw`^(${terms("player_names")})\s*`, "i");
const PAUSE_COMMANDS = new RegExp(String.raw`^(?:${terms("pause_commands")})`);
const NEXT_COMMANDS = new RegExp(String.raw`^(?:${terms("next_commands")})`);
const MUTE_COMMANDS = new RegExp(String.raw`^(?:${terms("mute_commands")})`);
const PLAY_COMMANDS = new RegExp(String.raw`^(?:${terms("play_commands")})$`);
const SEARCH_SUFFIX = new RegExp(
  String.raw`(?:${terms("object_particles")})?\s*(?:${terms("search_endings")})(?:\s*(?:${terms("request_endings")}))?[.!?]*$`,
);
const AUTOPLAY_WORDS = new RegExp(terms("autoplay_words"));

export function parseYoutube(text: string): YoutubeRequest | null {
  const raw = text.trim().replace(WAKE_NAMES, "");
  if (!PLAYER_START.test(raw)) return null;
  const query = raw.replace(PLAYER_PREFIX, "").trim();
  if (PAUSE_COMMANDS.test(query)) return { action: "pause" };
  if (NEXT_COMMANDS.test(query)) return { action: "next" };
  if (MUTE_COMMANDS.test(query)) return { action: "mute" };
  if (PLAY_COMMANDS.test(query)) return { action: "play" };
  const cleaned = query.replace(SEARCH_SUFFIX, "").trim();
  return cleaned
    ? { action: "search", query: cleaned, autoplay: AUTOPLAY_WORDS.test(query) }
    : { action: "open" };
}
export function claim(text: string, org: string) {
  const request = parseYoutube(text);
  if (!request) return false;
  queueYoutube(org, request);
  return true;
}
