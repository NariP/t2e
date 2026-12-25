import { useText } from "@/features/organizations/language";
import type { BotRow } from "@/lib/bots";
import { PROVIDERS } from "@/lib/providers";
import { BotTierPicker } from "./bot-tier-picker";
export function BotTierField({ bot, disabled }: { bot: BotRow; disabled: boolean }) {
  const t = useText();
  return (
    <fieldset>
      <legend>{t("Model tier table", "모델 등급표")}</legend>
      <small className="text-muted-foreground">
        {t(
          "Models this bot uses for its chat and assigned tasks. Choosing a preset applies it right away.",
          "이 봇의 대화와 맡긴 일에 쓸 모델이에요. 프리셋을 고르면 바로 적용돼요.",
        )}
      </small>
      <div className="max-w-sm">
        <BotTierPicker
          alwaysPick
          botId={bot.id}
          provider={bot.provider ?? PROVIDERS[0]}
          disabled={disabled}
          manageLabel={t("Create · Change presets", "프리셋 만들기 · 바꾸기")}
        />
      </div>
    </fieldset>
  );
}
