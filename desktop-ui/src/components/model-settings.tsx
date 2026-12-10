import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { readStored, writeStored } from "@/lib/stored";
import { type ModelChoice, call, nativeWorkspace } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

import type { Provider } from "@/lib/providers";
export type ModelSelection = { model: string; effort: string };
export const defaultModelSelection: Record<Provider, ModelSelection> = {
  claude: { model: "opus", effort: "" },
  codex: { model: "gpt-6-astra", effort: "high" },
  gemini: { model: "gemini-4-neon", effort: "high" },
};
export function savedModelSelection(provider: Provider): ModelSelection {
  const revision = "opus-astra-high-v1";
  if (readStored(`my-agent.defaults.${provider}`) !== revision) {
    const selection = defaultModelSelection[provider];
    writeStored(`my-agent.model.${provider}`, selection.model);
    writeStored(`my-agent.effort.${provider}`, selection.effort);
    writeStored(`my-agent.defaults.${provider}`, revision);
  }
  return {
    model: readStored(`my-agent.model.${provider}`) ?? defaultModelSelection[provider].model,
    effort: readStored(`my-agent.effort.${provider}`) ?? defaultModelSelection[provider].effort,
  };
}
const catalogs = new Map<Provider, Promise<ModelChoice[]>>();
function catalog(provider: Provider) {
  const cached = catalogs.get(provider);
  if (cached) return cached;
  const request = call<ModelChoice[]>("model_catalog", { provider }).catch((error) => {
    catalogs.delete(provider);
    throw error;
  });
  catalogs.set(provider, request);
  return request;
}

export function ModelSettings({
  provider,
  model,
  effort,
  disabled = false,
  compact = false,
  openRequest = 0,
  autoLabel,
  remember = true,
  onChange,
}: ModelSelection & {
  provider: Provider;
  disabled?: boolean;
  compact?: boolean;
  openRequest?: number;
  autoLabel?: string;
  remember?: boolean;
  onChange: (selection: ModelSelection) => void;
}) {
  const [expanded, setExpanded] = useState(!!openRequest);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    if (openRequest) setExpanded(true);
  }
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const loadKey = `${provider}\n${retry}`;
  const [shownKey, setShownKey] = useState(loadKey);
  if (shownKey !== loadKey) {
    setShownKey(loadKey);
    setModels(null);
    setError("");
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    let live = true;
    if (nativeWorkspace) {
      void catalog(provider)
        .then((list) => {
          if (live) setModels(list);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "모델 설정을 불러오지 못했어요."));
        });
    }
    return () => {
      live = false;
    };
  }, [provider, retry]);
  const efforts = models?.find((item) => item.id === model)?.efforts || [];
  function change(selection: ModelSelection) {
    if (remember) {
      writeStored(`my-agent.model.${provider}`, selection.model);
      writeStored(`my-agent.effort.${provider}`, selection.effort);
    }
    onChange(selection);
  }
  const controls = (
    <div className="model-settings">
      <div className="model-setting">
        <Select
          label="모델 선택"
          value={model}
          disabled={disabled || !models}
          onValueChange={(value) => change({ model: value, effort: "" })}
          options={[
            { value: "", label: autoLabel ? `자동 (${autoLabel})` : "자동" },
            ...(model && !models?.some((m) => m.id === model)
              ? [
                  {
                    value: model,
                    label: model === "opus" ? "Opus" : model === "gpt-6-astra" ? "Astra" : model,
                  },
                ]
              : []),
            ...(models || []).map((m) => ({ value: m.id, label: m.name })),
          ]}
        />
      </div>
      <div className="model-setting">
        <Select
          label="에포트 선택"
          value={effort}
          disabled={disabled || !efforts.length}
          onValueChange={(value) => change({ model, effort: value })}
          options={[
            { value: "", label: "자동" },
            ...(effort && !efforts.includes(effort) ? [{ value: effort, label: effort }] : []),
            ...efforts.map((value) => ({ value, label: value })),
          ]}
        />
      </div>
      {!nativeWorkspace ? (
        <span
          className="model-status"
          title="모델 선택은 Mac 앱에서 이용할 수 있어요."
          aria-label="모델 선택은 Mac 앱에서 이용할 수 있어요."
        >
          ⓘ
        </span>
      ) : error ? (
        <span role="alert">
          목록을 불러오지 못했어요.{" "}
          <Button
            variant="link"
            size="xs"
            type="button"
            title={error}
            onClick={() => setRetry((v) => v + 1)}
          >
            다시 시도
          </Button>
        </span>
      ) : (
        !models && (
          <output
            className="model-status"
            data-inline="span"
            aria-label="모델 목록 확인 중"
            title="모델 목록 확인 중"
          >
            …
          </output>
        )
      )}
    </div>
  );
  if (!compact) return controls;
  const modelName =
    models?.find((item) => item.id === model)?.name ||
    ({ opus: "Opus", "gpt-6-astra": "GPT-6 Astra" }[model] ?? model) ||
    autoLabel ||
    "자동";
  const effortName = effort
    ? effort.charAt(0).toUpperCase() + effort.slice(1)
    : autoLabel
      ? ""
      : "자동";
  return (
    <Popover open={expanded} onOpenChange={setExpanded}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="composer-model-trigger"
          disabled={disabled}
          aria-label={`모델 및 에포트: ${modelName}, ${effortName}`}
        >
          <span className="composer-model-name">{modelName}</span>
          <span className="composer-effort-name">{effortName}</span>
          <ChevronDown size={12} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-settings-popover"
        side="top"
        align="end"
        sideOffset={10}
        collisionPadding={12}
        aria-label="모델 및 에포트 설정"
      >
        <div className="composer-settings-labels">
          <span>모델</span>
          <span>에포트</span>
        </div>
        {controls}
      </PopoverContent>
    </Popover>
  );
}
