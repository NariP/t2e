import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import "./player.css";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Music2, Settings2 } from "@/features/addons/icons";
import type { AddonHeaderProps } from "@/features/addons/native-types";
import { useState } from "react";
import { YoutubePlayerControls } from "./controls.tsx";
import { useNowPlayingYoutubePlayer } from "./state.ts";
export function YoutubePopover({ org, onOpen, onVisibilityChange }: AddonHeaderProps) {
  const t = useText();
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
          aria-label={t("Music player", "음악 플레이어")}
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
        aria-label={t("Music player", "음악 플레이어")}
      >
        <div className="youtube-mini-heading">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("YouTube account and playlist settings", "YouTube 계정 및 재생목록 설정")}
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
            <ErrorLine>{snapshot.player.error}</ErrorLine>
          </>
        ) : (
          <div className="youtube-mini-empty">
            <p>{t("Choose music to play.", "재생할 음악을 선택해 주세요.")}</p>
            <Button variant="outline" onClick={openSettings}>
              {t("Open YouTube", "YouTube 열기")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
