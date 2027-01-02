import { useText } from "@/features/organizations/language";
import {
  DEFAULT_TIER_PRESET,
  type TierPresetList,
  presetName,
} from "@/features/organizations/tier-presets";
import { useBots } from "@/lib/bots";
import { Select } from "./ui/select";

const MIXED = "";

export function BotTierPresets({
  list,
  busy,
  onAssign,
}: {
  list: TierPresetList;
  busy: boolean;
  onAssign: (bots: string[], preset: string) => void;
}) {
  const t = useText();
  const bots = useBots();
  if (!bots.length) return null;
  const options = list.presets.map((item) => ({ value: item.id, label: presetName(t, item) }));
  const chosen = (bot: string) => list.bots[bot] ?? DEFAULT_TIER_PRESET;
  const first = chosen(bots[0]?.id ?? "");
  const shared = bots.every((bot) => chosen(bot.id) === first) ? first : MIXED;
  return (
    <section className="settings-section" aria-label={t("Presets per bot", "봇별 프리셋")}>
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Presets per bot", "봇별 프리셋")}</h3>
          <p className="settings-hint">
            {t(
              "Choose a preset for each bot. It applies from that bot's next reply and newly assigned tasks.",
              "봇마다 쓸 프리셋을 골라요. 고르면 그 봇의 다음 답과 새로 맡기는 일부터 적용돼요.",
            )}
          </p>
        </div>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-label">
            <span>{t("All bots", "모든 봇")}</span>
            <small>
              {bots.length === 1
                ? t(
                    "Switches 1 bot to the same preset at once.",
                    "봇 1개를 한꺼번에 같은 프리셋으로 바꿔요.",
                  )
                : t(
                    "Switches {count} bots to the same preset at once.",
                    "봇 {count}개를 한꺼번에 같은 프리셋으로 바꿔요.",
                    { count: bots.length },
                  )}
            </small>
          </div>
          <Select
            label={t("Preset for all bots", "모든 봇의 프리셋")}
            value={shared}
            disabled={busy}
            onValueChange={(preset) => {
              if (preset !== MIXED)
                onAssign(
                  bots.map((bot) => bot.id),
                  preset,
                );
            }}
            options={[
              { value: MIXED, label: t("Differs per bot", "봇마다 다름"), disabled: true },
              ...options,
            ]}
          />
        </div>
        {bots.map((bot) => (
          <div key={bot.id} className="settings-row">
            <div className="settings-label">
              <span>{bot.name}</span>
            </div>
            <Select
              label={t("{name} preset", "{name} 프리셋", { name: bot.name })}
              value={chosen(bot.id)}
              disabled={busy}
              onValueChange={(preset) => onAssign([bot.id], preset)}
              options={options}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
