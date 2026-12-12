import { Select } from "@/components/ui/select";
import { appToast, notifyFailure } from "@/components/ui/toast";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { type Provider, providerName } from "@/lib/providers";
import {
  activateRunnerProfile,
  displayProfileMeta,
  filterVisibleProfiles,
  useRunnerProfiles,
} from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { type ModelChoice, call, nativeWorkspace } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { StatusBadge } from "./ui/status-badge";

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
const catalogs = new Map<string, Promise<ModelChoice[]>>();
function catalog(provider: Provider, profileKey = "") {
  const cacheKey = `${provider}:${profileKey}`;
  const cached = catalogs.get(cacheKey);
  if (cached) return cached;
  const request = call<ModelChoice[]>("model_catalog", { provider }).catch((error) => {
    catalogs.delete(cacheKey);
    throw error;
  });
  catalogs.set(cacheKey, request);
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
  pinnedProfileId = null,
  onSelectPinnedProfile,
  onChange,
}: ModelSelection & {
  provider: Provider;
  disabled?: boolean;
  compact?: boolean;
  openRequest?: number;
  autoLabel?: string;
  remember?: boolean;
  pinnedProfileId?: string | null;
  onSelectPinnedProfile?: (profileId: string | null) => void;
  onChange: (selection: ModelSelection) => void;
}) {
  const [expanded, setExpanded] = useState(!!openRequest);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    if (openRequest) setExpanded(true);
  }
  const { status: profilesStatus } = useRunnerProfiles();
  const hide = useHide();
  const providerProfiles = profilesStatus?.providers?.[provider] ?? null;
  const visibleProfiles = providerProfiles
    ? filterVisibleProfiles(providerProfiles.profiles, hide)
    : [];
  const pinnedProfile = pinnedProfileId
    ? (visibleProfiles.find((item) => item.id === pinnedProfileId) ?? null)
    : null;
  const activeProfile =
    pinnedProfile ??
    visibleProfiles.find(
      (item) => item.id === providerProfiles?.activeProfileId || item.isActive,
    ) ??
    null;
  const activeDisplay = activeProfile ? displayProfileMeta(activeProfile, hide) : null;
  const activeProfileKey = activeProfile?.id ?? "";
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const loadCatalog = useCallback(
    async (targetProvider: Provider, targetProfileKey: string, reset = true) => {
      if (!nativeWorkspace) return;
      const seq = ++seqRef.current;
      if (reset) {
        setModels(null);
        setError("");
      }
      await catalog(targetProvider, targetProfileKey)
        .then((list) => {
          if (seq === seqRef.current) setModels(list);
        })
        .catch((e) => {
          if (seq === seqRef.current) setError(errorMessage(e, "모델 설정을 불러오지 못했어요."));
        });
    },
    [],
  );
  const invalidateCatalog = () => {
    catalogs.clear();
    void loadCatalog(provider, activeProfileKey);
  };
  signals.runnerProfilesChange.useOn(invalidateCatalog);
  useHostEvent("t2e:runner-profiles-changed", invalidateCatalog);
  const loadKey = `${provider}\n${activeProfileKey}`;
  const [shownKey, setShownKey] = useState(loadKey);
  if (shownKey !== loadKey) {
    setShownKey(loadKey);
    setModels(null);
    setError("");
  }
  useEffect(() => {
    void loadCatalog(provider, activeProfileKey, false);
    return () => {
      seqRef.current++;
    };
  }, [provider, activeProfileKey, loadCatalog]);
  const efforts = models?.find((item) => item.id === model)?.efforts || [];
  function change(selection: ModelSelection) {
    if (remember) {
      writeStored(`my-agent.model.${provider}`, selection.model);
      writeStored(`my-agent.effort.${provider}`, selection.effort);
    }
    onChange(selection);
  }
  async function handleProfileSwitch(profileId: string) {
    if (switchingProfile || !profileId || profileId === activeProfileKey) return;
    setSwitchingProfile(true);
    await attempt(
      async () => {
        const next = await activateRunnerProfile({ runner: provider, profileId });
        catalogs.clear();
        void loadCatalog(provider, profileId);
        appToast.success(`${providerName(provider, true)} 프로필을 '${next.label}'로 전환했어요.`);
      },
      async (cause) => {
        notifyFailure("runner-profile-switch", cause, "프로필을 전환하지 못했어요.");
      },
      async () => {
        setSwitchingProfile(false);
      },
    );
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
            onClick={() => void loadCatalog(provider, activeProfileKey)}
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
          aria-label={`모델 및 에포트: ${modelName}, ${effortName}${activeDisplay ? `, 프로필 ${activeDisplay.label}` : ""}`}
        >
          {activeDisplay && (
            <span className="composer-profile-name">
              {activeDisplay.label}
              {!activeProfile?.connected ? " (!)" : ""}
            </span>
          )}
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
        {providerProfiles && (
          <div className="composer-profile-row">
            <div className="composer-profile-head">
              <span>프로필</span>
              <Button
                variant="link"
                size="xs"
                type="button"
                onClick={() => {
                  setExpanded(false);
                  signals.settingsTab.send("agents");
                }}
              >
                프로필 추가 · 로그인 관리…
              </Button>
            </div>
            <Select
              label={`${providerName(provider, true)} 프로필`}
              value={activeProfile?.id ?? providerProfiles.activeProfileId}
              disabled={disabled || switchingProfile}
              onValueChange={(value) => {
                if (onSelectPinnedProfile) {
                  onSelectPinnedProfile(value === providerProfiles.activeProfileId ? null : value);
                  return;
                }
                void handleProfileSwitch(value);
              }}
              options={visibleProfiles.map((item) => {
                const shown = displayProfileMeta(item, hide);
                return {
                  value: item.id,
                  label: `${shown.label}${shown.accountHint ? ` (${shown.accountHint})` : item.connected ? "" : " · 로그인 필요"}`,
                };
              })}
            />
            {pinnedProfile && <StatusBadge tone="info">고정 프로필 적용 중</StatusBadge>}
            <p className="composer-profile-hint">
              전역 기본 프로필 변경은 새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요.
            </p>
          </div>
        )}
        <div className="composer-settings-labels">
          <span>모델</span>
          <span>에포트</span>
        </div>
        {controls}
      </PopoverContent>
    </Popover>
  );
}
