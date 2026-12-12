import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "@/features/addons/icons";
import type { Playback } from "./state.ts";
import "./player.css";
const clock = (seconds = 0) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
const repeatLabels: Record<NonNullable<Playback["repeat"]>, string> = {
  one: "한 곡",
  all: "전체",
  off: "꺼짐",
};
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
  const repeatLabel = repeatLabels[player.repeat ?? "off"] ?? repeatLabels.off;
  return (
    <section
      className="youtube-player"
      data-playing={player.ready && !player.paused}
      aria-label="YouTube 플레이어"
    >
      <div className="youtube-artwork">
        {player.thumbnail && /^https:\/\//.test(player.thumbnail) ? (
          <img src={player.thumbnail} alt="현재 영상 썸네일" />
        ) : (
          <Music2 size={36} strokeWidth={1.4} />
        )}
      </div>
      <div className="youtube-track">
        <strong>{player.title || "재생할 영상을 선택하세요"}</strong>
        <span>{accountName || "계정을 선택하세요"}</span>
      </div>
      <div className="youtube-progress">
        <Slider
          label="재생 위치"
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
          aria-label="셔플"
          aria-pressed={!!player.shuffle}
          disabled={!player.ready || !player.canShuffle || modeBusy}
          onClick={() => onControl("shuffle")}
        >
          <Shuffle />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="이전 영상"
          disabled={!player.ready || !player.canPrevious}
          onClick={() => onControl("previous")}
        >
          <SkipBack />
        </Button>
        <Button
          className="youtube-play"
          size="icon-lg"
          aria-label={player.ready && !player.paused ? "일시정지" : "재생"}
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
          aria-label="다음 영상"
          disabled={!player.ready || !player.canNext}
          onClick={() => onControl("next")}
        >
          <SkipForward />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`반복: ${repeatLabel}`}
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
          aria-label={player.muted ? "음소거 해제" : "음소거"}
          disabled={!player.ready}
          onClick={() => onControl("mute")}
        >
          {player.muted ? <VolumeX /> : <Volume2 />}
        </Button>
        <Slider
          label="음량"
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
