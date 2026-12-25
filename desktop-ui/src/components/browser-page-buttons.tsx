import { useText } from "@/features/organizations/language";
import { ArrowLeft, ArrowRight, RotateCw, Volume2, VolumeX } from "lucide-react";
import { Button } from "./ui/button";

export function BrowserPageButtons({
  disabled,
  sound,
  act,
}: {
  disabled: boolean;
  sound: boolean;
  act: (action: string, more?: { on: boolean }) => void;
}) {
  const t = useText();
  const soundLabel = sound ? t("Mute", "소리 끄기") : t("Unmute", "소리 켜기");
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Back", "뒤로")}
        disabled={disabled}
        onClick={() => act("back")}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Forward", "앞으로")}
        disabled={disabled}
        onClick={() => act("forward")}
      >
        <ArrowRight />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Refresh", "새로고침")}
        disabled={disabled}
        onClick={() => act("reload")}
      >
        <RotateCw />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={soundLabel}
        title={soundLabel}
        aria-pressed={sound}
        disabled={disabled}
        onClick={() => act("sound", { on: !sound })}
      >
        {sound ? <Volume2 /> : <VolumeX />}
      </Button>
    </>
  );
}
