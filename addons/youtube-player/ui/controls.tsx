import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, MenuButton } from "@/components/ui/rows";
import { Slider } from "@/components/ui/slider";
import {
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "@/features/addons/icons";
import { useText } from "@/features/organizations/language";
import type { ReactNode } from "react";
import type { YoutubeTrack } from "./queue.ts";
import type { Playback } from "./state.ts";
import "./player.css";
const clock = (seconds = 0) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
export function YoutubePlayerControls({
  player,
  accountName,
  canPlay,
  modeBusy = false,
  onControl,
}: {
  player: Playback;
  accountName: string;
  canPlay: boolean;
  modeBusy?: boolean;
  onControl: (action: string, value?: number) => void;
}) {
  const t = useText();
  const repeatLabels: Record<NonNullable<Playback["repeat"]>, string> = {
    one: t("One track", "한 곡"),
    all: t("All", "전체"),
    off: t("Off", "꺼짐"),
  };
  const repeatLabel = repeatLabels[player.repeat ?? "off"] ?? repeatLabels.off;
  return (
    <section
      className="youtube-player"
      data-playing={player.ready && !player.paused}
      aria-label={t("YouTube player", "YouTube 플레이어")}
    >
      <div className="youtube-artwork">
        {player.thumbnail && /^https:\/\//.test(player.thumbnail) ? (
          <img src={player.thumbnail} alt={t("Current video thumbnail", "현재 영상 썸네일")} />
        ) : (
          <Music2 size={36} strokeWidth={1.4} />
        )}
      </div>
      <div className="youtube-track">
        <strong>{player.title || t("Choose a video to play", "재생할 영상을 선택하세요")}</strong>
        <span>{accountName || t("Choose an account", "계정을 선택하세요")}</span>
      </div>
      <div className="youtube-progress">
        <Slider
          label={t("Playback position", "재생 위치")}
          min={0}
          max={player.duration || 1}
          value={Math.min(player.currentTime || 0, player.duration || 1)}
          step={1}
          disabled={!player.ready || !player.duration}
          onChange={(value) => onControl("seek", value)}
        />
        <div>
          <span>{clock(player.currentTime)}</span>
          <span>{clock(player.duration)}</span>
        </div>
      </div>
      <div className="youtube-transport">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Shuffle", "셔플")}
          aria-pressed={!!player.shuffle}
          disabled={!player.ready || !player.canShuffle || modeBusy}
          onClick={() => onControl("shuffle")}
        >
          <Shuffle />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Previous video", "이전 영상")}
          disabled={!player.ready || !player.canPrevious}
          onClick={() => onControl("previous")}
        >
          <SkipBack />
        </Button>
        <Button
          className="youtube-play"
          size="icon-lg"
          aria-label={player.ready && !player.paused ? t("Pause", "일시정지") : t("Play", "재생")}
          disabled={!canPlay}
          onClick={() => {
            onControl(player.ready && !player.paused ? "pause" : "play");
          }}
        >
          {player.ready && !player.paused ? <Pause /> : <Play />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Next video", "다음 영상")}
          disabled={!player.ready || !player.canNext}
          onClick={() => onControl("next")}
        >
          <SkipForward />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Repeat: {mode}", "반복: {mode}", { mode: repeatLabel })}
          aria-pressed={player.repeat === "one" || player.repeat === "all"}
          disabled={!player.ready || modeBusy}
          onClick={() => onControl("repeat")}
        >
          {player.repeat === "one" ? <Repeat1 /> : <Repeat />}
        </Button>
      </div>
      <div className="youtube-volume">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={player.muted ? t("Unmute", "음소거 해제") : t("Mute", "음소거")}
          disabled={!player.ready}
          onClick={() => onControl("mute")}
        >
          {player.muted ? <VolumeX /> : <Volume2 />}
        </Button>
        <Slider
          label={t("Volume", "음량")}
          min={0}
          max={1}
          step={0.01}
          value={player.muted ? 0 : (player.volume ?? 1)}
          disabled={!player.ready}
          onChange={(value) => onControl("volume", value)}
        />
      </div>
    </section>
  );
}

export function TrackPlayItem({
  track,
  current,
  onPlay,
  children,
}: { track: YoutubeTrack; current: boolean; onPlay: (id: string) => void; children: ReactNode }) {
  const t = useText();
  return (
    <Item
      className="youtube-result-play"
      aria-current={current ? true : undefined}
      aria-label={t("Play {title}", "{title} 재생", { title: track.title })}
      onClick={() => onPlay(track.id)}
    >
      {children}
    </Item>
  );
}

export function PlaylistForm({
  name,
  url,
  setName,
  setUrl,
  disabled,
  create,
  cancel,
}: {
  name: string;
  url: string;
  setName: (value: string) => void;
  setUrl: (value: string) => void;
  disabled: boolean;
  create: () => Promise<void>;
  cancel: () => void;
}) {
  const t = useText();
  return (
    <div className="youtube-inline-add">
      <form
        className="youtube-form youtube-playlist-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Input
          aria-label={t("Playlist name", "재생목록 이름")}
          maxLength={120}
          placeholder={t("New playlist name", "새 재생목록 이름")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <details>
          <summary>
            {t("Import from a YouTube playlist URL", "YouTube 재생목록 주소로 가져오기")}
          </summary>
          <Input
            aria-label={t("YouTube playlist URL", "YouTube 재생목록 URL")}
            placeholder={t("YouTube playlist address", "YouTube 재생목록 주소")}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </details>
        <p className="youtube-empty">
          {t("Playlists you create are saved in T2E.", "직접 만든 목록은 티투이에 저장돼요.")}
        </p>
        <div className="youtube-form-actions">
          <Button type="button" variant="ghost" onClick={cancel}>
            {t("Cancel", "취소")}
          </Button>
          <Button variant="outline" disabled={disabled || (!name.trim() && !url.trim())}>
            {t("Create", "만들기")}
          </Button>
        </div>
      </form>
    </div>
  );
}
export function UpcomingTracks({
  queue,
  cursor,
  play,
}: {
  queue: YoutubeTrack[];
  cursor: number;
  play: (track: YoutubeTrack, index: number) => void;
}) {
  const t = useText();
  return (
    <details className="youtube-up-next">
      <summary>
        {t("Queue · {count} tracks", "재생 순서 · {count}곡", {
          count: queue.length - cursor,
        })}
      </summary>
      {queue.slice(cursor).map((track, i) => (
        <MenuButton
          key={track.id}
          onClick={() => {
            play(track, cursor + i);
          }}
        >
          {i === 0
            ? t("Playing · {title}", "재생 중 · {title}", { title: track.title })
            : `${i + 1}. ${track.title}`}
        </MenuButton>
      ))}
    </details>
  );
}

export function TrackSearch({
  search,
  setSearch,
  submit,
  disabled,
}: {
  search: string;
  setSearch: (value: string) => void;
  submit: (query: string) => Promise<void>;
  disabled: boolean;
}) {
  const t = useText();
  return (
    <form
      className="youtube-search"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(search);
      }}
    >
      <Input
        bare
        aria-label={t("Search YouTube", "YouTube 검색")}
        placeholder={t("Search for music", "듣고 싶은 음악 검색")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("Search tracks", "곡 검색")}
        disabled={disabled || !search.trim()}
      >
        <Search size={16} />
      </Button>
    </form>
  );
}
export function DeletePlaylist({
  busy,
  cancel,
  remove,
}: { busy: boolean; cancel: () => void; remove: () => void }) {
  const t = useText();
  return (
    <div className="youtube-delete-confirm" role="alert">
      <p>
        {t(
          "Delete the playlist saved in T2E? The original will stay on YouTube.",
          "티투이에 저장한 목록을 삭제할까요? YouTube 원본은 유지돼요.",
        )}
      </p>
      <div>
        <Button disabled={busy} onClick={remove}>
          {t("Delete", "삭제")}
        </Button>
        <Button variant="ghost" onClick={cancel}>
          {t("Cancel", "취소")}
        </Button>
      </div>
    </div>
  );
}
