import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import {
  DEFAULT_TIER_PRESET,
  type TierPresetList,
  presetName,
} from "@/features/organizations/tier-presets";
import { errorMessage } from "@/lib/error-text";
import {
  type TierKey,
  type TierTable,
  botTiers,
  modelLabel,
  unsetPreferredLabel,
} from "@/lib/model-tiers";
import { type Provider, providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { call, remoteWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import "./bot-tier-picker.css";

function TierRow({
  name,
  provider,
  table,
  tier,
}: { name: string; provider: Provider; table: TierTable; tier: TierKey }) {
  const t = useText();
  const runner = table[tier].preferred || provider;
  const { model, effort } = table[tier][runner];
  return (
    <li>
      <span>{name}</span>
      {table[tier].preferred ? (
        <AgentMark provider={runner} />
      ) : (
        <span className="col-span-3 text-xs text-muted-foreground">{unsetPreferredLabel(t)}</span>
      )}
      <span className="col-start-3">
        {model
          ? modelLabel(model, t)
          : t("{provider} default model", "{provider} 기본 모델", {
              provider: providerName(runner),
            })}
      </span>
      <small>{effort}</small>
    </li>
  );
}

const presetOf = (list: TierPresetList | null, botId: string) =>
  list?.bots[botId] || DEFAULT_TIER_PRESET;

export function BotTierPicker({
  botId,
  provider,
  disabled = false,
  alwaysPick = false,
  manageLabel,
  onManage,
}: {
  botId: string;
  provider: Provider;
  disabled?: boolean;
  alwaysPick?: boolean;
  manageLabel: string;
  onManage?: () => void;
}) {
  const t = useText();
  const [table, setTable] = useState<TierTable | null>(null);
  const [list, setList] = useState<TierPresetList | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    const next = botId
      ? await call("tier_presets", { operation: "list" }).catch(() => ({ presets: [], bots: {} }))
      : null;
    if (turn !== latest.current) return;
    setList(next);
    try {
      const rows = await call("model_tiers", { operation: "get", preset: presetOf(next, botId) });
      if (turn !== latest.current) return;
      setTable(rows);
      setError("");
    } catch (e) {
      if (turn === latest.current)
        setError(
          errorMessage(e, {
            en: "Could not load the tier table.",
            ko: "등급표를 불러오지 못했어요.",
          }),
        );
    }
  }, [botId]);
  useEffect(() => void load(), [load]);
  signals.modelTiersChange.useOn(() => void load());
  const pick = (next: string) =>
    void call("tier_presets", { operation: "assign", bots: [botId], preset: next }).catch((e) =>
      setError(
        errorMessage(e, { en: "Could not change the preset.", ko: "프리셋을 바꾸지 못했어요." }),
      ),
    );
  const presets = list?.presets ?? [];
  const canPick = !!botId && presets.length > (alwaysPick ? 0 : 1);
  return (
    <div className="bot-tier-picker">
      <ErrorLine>{error}</ErrorLine>
      {canPick && (
        <div className="model-tier-cell mb-2 justify-between">
          <span className="text-xs text-muted-foreground">{t("Preset", "프리셋")}</span>
          <Select
            compact
            label={t("This bot's preset", "이 봇의 프리셋")}
            value={presetOf(list, botId)}
            disabled={disabled}
            onValueChange={pick}
            options={presets.map((item) => ({ value: item.id, label: presetName(t, item) }))}
          />
        </div>
      )}
      {table && (
        <ul>
          {botTiers(t).map((tier) => (
            <TierRow
              key={tier.key}
              name={tier.label}
              tier={tier.key}
              provider={provider}
              table={table}
            />
          ))}
        </ul>
      )}
      {!remoteWorkspace && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="underline underline-offset-4"
          onClick={() => {
            signals.settingsTab.send("agents");
            onManage?.();
          }}
        >
          {manageLabel}
        </Button>
      )}
    </div>
  );
}
