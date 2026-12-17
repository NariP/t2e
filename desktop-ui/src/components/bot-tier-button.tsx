import { ErrorLine } from "@/components/ui/error-line";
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
  openRequest = 0,
}: { label: string; provider: Provider; openRequest?: number }) {
  const [open, setOpen] = useState(false);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    setOpen(true);
  }
  const [table, setTable] = useState<TierTable | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    void call<TierTable>("model_tiers", { operation: "get" })
      .then((next) => {
        setTable(next);
        setError("");
      })
      .catch((e) => setError(errorMessage(e, "등급표를 불러오지 못했어요.")));
  }, [open]);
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
