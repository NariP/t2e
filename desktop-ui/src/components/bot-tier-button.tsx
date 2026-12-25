import { useText } from "@/features/organizations/language";
import type { Provider } from "@/lib/providers";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { BotTierPicker } from "./bot-tier-picker";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export function BotTierButton({
  label,
  provider,
  botId = "",
  openRequest = 0,
}: { label: string; provider: Provider; botId?: string; openRequest?: number }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    setOpen(true);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="composer-model-trigger"
          aria-label={t("Bot model: {label}", "봇 모델: {label}", { label })}
        >
          <span className="composer-model-name">{label}</span>
          <ChevronDown size={12} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-settings-popover bot-tier-popover"
        aria-label={t("Model tier table", "모델 등급표")}
        side="top"
        align="end"
        sideOffset={10}
        collisionPadding={12}
      >
        <h3>{t("Model tier table", "모델 등급표")}</h3>
        <BotTierPicker
          botId={botId}
          provider={provider}
          manageLabel={t("Change tier table", "등급표 바꾸기")}
          onManage={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
