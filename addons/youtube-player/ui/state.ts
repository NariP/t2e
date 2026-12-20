import { create } from "../../../desktop-ui/src/features/addons/store.ts";
export type Playback = {
  ready: boolean;
  ended?: boolean;
  videoId?: string | null;
  repeat?: "off" | "all" | "one";
  shuffle?: boolean;
  canRepeatAll?: boolean;
  canShuffle?: boolean;
  canNext?: boolean;
  canPrevious?: boolean;
  paused?: boolean;
  muted?: boolean;
  title?: string;
  thumbnail?: string;
  currentTime?: number;
  duration?: number;
  volume?: number;
  error?: string;
};
export type PlayerSnapshot = {
  owner: symbol;
  player: Playback;
  accountName: string;
  canPlay: boolean;
  busy: boolean;
  control: (action: string, value?: number) => void;
};
type Players = { players: Record<string, PlayerSnapshot>; last?: string };
const usePlayers = create<Players>(() => ({ players: {} }));
const playing = (snapshot: PlayerSnapshot | undefined) =>
  !!snapshot?.player.ready && !snapshot.player.paused;
function nowPlaying({ players, last }: Players, preferredOrg: string) {
  const lastPlayer = last ? players[last] : undefined;
  const all = Object.values(players);
  if (playing(lastPlayer)) return lastPlayer;
  const active = all.find(playing);
  if (active) return active;
  if (lastPlayer?.player.ready) return lastPlayer;
  const preferred = players[preferredOrg];
  return preferred?.player.ready ? preferred : all.find((s) => s.player.ready) || preferred;
}
export const useYoutubePlayer = (org: string) => usePlayers((state) => state.players[org]);
export const useNowPlayingYoutubePlayer = (org: string) =>
  usePlayers((state) => nowPlaying(state, org));
export function publishYoutubePlayer(org: string, value: PlayerSnapshot) {
  usePlayers.setState(
    (old) => ({
      players: { ...old.players, [org]: value },
      last: playing(value) && (!playing(old.players[org]) || !old.last) ? org : old.last,
    }),
    true,
  );
}
export function removeYoutubePlayer(org: string, owner: symbol) {
  usePlayers.setState((old) => {
    if (old.players[org]?.owner !== owner) return old;
    const players = { ...old.players };
    delete players[org];
    return { players, last: old.last === org ? undefined : old.last };
  }, true);
}
export const readYoutubePlayer = (org: string) => usePlayers.getState().players[org];
export const readNowPlayingYoutubePlayer = (org: string) => nowPlaying(usePlayers.getState(), org);
export const subscribeYoutubePlayer = (listener: () => void) => usePlayers.subscribe(listener);
