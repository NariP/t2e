import { ErrorLine } from "@/components/ui/error-line";
import { DEFAULT_TIER_PRESET, type TierPresetList } from "@/features/organizations/tier-presets";
import { errorMessage } from "@/lib/error-text";
import { TIERS, type TierKey, type TierTable, modelLabel } from "@/lib/model-tiers";
import { type Provider, providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { call, remoteWorkspace } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Select } from "./ui/select";
import "./bot-tier-button.css";

function TierRow({
  name,
  provider,
  table,
  tier,
}: { name: string; provider: Provider; table: TierTable; tier: TierKey }) {
  const runner = table[tier].preferred || provider;
  const { model, effort } = table[tier][runner];
  return (
    <li>
      <span>{name}</span>
      <AgentMark provider={runner} />
      <span>{model ? modelLabel(model) : `${providerName(runner)} 기본 모델`}</span>
      <small>{effort}</small>
    </li>
  );
}

export function BotTierButton({
  label,
  provider,
  botId = "",
  openRequest = 0,
}: { label: string; provider: Provider; botId?: string; openRequest?: number }) {
  const [open, setOpen] = useState(false);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    setOpen(true);
  }
  const [table, setTable] = useState<TierTable | null>(null);
  const [list, setList] = useState<TierPresetList | null>(null);
  const [error, setError] = useState("");
  const isListed = !botId || !!list;
  const preset = (botId && list?.bots[botId]) || DEFAULT_TIER_PRESET;
  useEffect(() => {
    if (!open || !botId) return;
    void call("tier_presets", { operation: "list" })
      .then(setList)
      .catch(() => setList({ presets: [], bots: {} }));
  }, [open, botId]);
  useEffect(() => {
    if (!open || !isListed) return;
    void call("model_tiers", { operation: "get", preset })
      .then((next) => {
        setTable(next);
        setError("");
      })
      .catch((e) => setError(errorMessage(e, "등급표를 불러오지 못했어요.")));
  }, [open, isListed, preset]);
  const pick = (next: string) =>
    void call("tier_presets", { operation: "assign", bots: [botId], preset: next })
      .then(setList)
      .catch((e) => setError(errorMessage(e, "프리셋을 바꾸지 못했어요.")));
  const canPick = !!botId && !!list && list.presets.length > 1;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="composer-model-trigger"
          aria-label={`봇 모델: ${label}`}
        >
          <span className="composer-model-name">{label}</span>
          <ChevronDown size={12} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-settings-popover bot-tier-popover"
        aria-label="모델 등급표"
        side="top"
        align="end"
        sideOffset={10}
        collisionPadding={12}
      >
        <h3>모델 등급표</h3>
        <ErrorLine>{error}</ErrorLine>
        {canPick && (
          <div className="model-tier-cell mb-2 justify-between">
            <span className="text-xs text-muted-foreground">프리셋</span>
            <Select
              compact
              label="이 봇의 프리셋"
              value={preset}
              onValueChange={pick}
              options={list.presets.map((item) => ({ value: item.id, label: item.name }))}
            />
          </div>
        )}
        {table && (
          <ul>
            {TIERS.map((tier) => (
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
            onClick={() => {
              signals.settingsTab.send("agents");
              setOpen(false);
            }}
          >
            등급표 바꾸기
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
