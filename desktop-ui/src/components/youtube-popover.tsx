import "@/youtube-player.css";
import { useNowPlayingYoutubePlayer } from "@/lib/youtube-player-state";
import { Music2, Settings2 } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { YoutubePlayerControls } from "./youtube-player-controls";
export function YoutubePopover({
  org,
  onOpen,
  onVisibilityChange,
}: { org: string; onOpen: () => void; onVisibilityChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const changeOpen = (value: boolean) => {
    setOpen(value);
    onVisibilityChange(value);
  };
  const snapshot = useNowPlayingYoutubePlayer(org);
  const openSettings = () => {
    changeOpen(false);
    onOpen();
  };
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="youtube-header-trigger"
          aria-label="음악 플레이어"
          data-playing={snapshot?.player.ready && !snapshot.player.paused}
        >
          <Music2 size={18} strokeWidth={1.6} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="youtube-mini-popover"
        align="end"
        sideOffset={10}
        collisionPadding={12}
        aria-label="음악 플레이어"
      >
        <div className="youtube-mini-heading">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="YouTube 계정 및 재생목록 설정"
            onClick={openSettings}
          >
            <Settings2 size={16} />
          </Button>
        </div>
        {snapshot ? (
          <>
            <YoutubePlayerControls
              player={snapshot.player}
              accountName={snapshot.accountName}
              canPlay={snapshot.canPlay}
              modeBusy={snapshot.busy}
              onControl={snapshot.control}
            />
            {snapshot.player.error && <p role="alert">{snapshot.player.error}</p>}
          </>
        ) : (
          <div className="youtube-mini-empty">
            <p>재생할 음악을 선택해 주세요.</p>
            <Button variant="outline" onClick={openSettings}>
              YouTube 열기
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
