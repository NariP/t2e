import { ErrorLine } from "@/components/ui/error-line";
import { Select } from "@/components/ui/select";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { lastChatModel } from "@/lib/host-chat";
import { useHostEvent } from "@/lib/host-events";
import { type ProviderProfile, type RegisteredProvider, p2, p2Available } from "@/lib/p2-commands";
import { type Provider, providerName } from "@/lib/providers";
import { runnerProfileSelection, useRunnerProfiles } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { type ModelChoice, call, nativeWorkspace } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { StatusBadge } from "./ui/status-badge";

export type ModelSelection = {
  model: string;
  effort: string;
  customProviderId?: string;
  customProfileId?: string;
  enableCodeMode?: boolean;
};

export function useChatRoute(
  session: { id: string; provider: Provider; runId?: string } | undefined,
  provider: Provider,
  scope: string,
) {
  const id = session?.provider === provider && p2Available() ? session.id : "";
  const key = JSON.stringify([scope, id, session?.runId, provider]);
  const [state, setState] = useState<{ key: string; selection?: ModelSelection; error?: string }>();
  useEffect(() => {
    if (!id) return;
    let live = true;
    void lastChatModel(id)
      .then((last) => {
        if (!live) return;
        const selection =
          last?.runner === provider && (last.customProviderId || last.enableCodeMode)
            ? {
                model: last.model,
                effort: last.effort ?? "",
                customProviderId: last.customProviderId,
                customProfileId: last.customProfileId,
                enableCodeMode: last.enableCodeMode,
              }
            : undefined;
        setState({ key, selection });
      })
      .catch((cause) => {
        if (live)
          setState({
            key,
            error: errorMessage(cause, {
              en: "Could not load this chat's model settings.",
              ko: "대화의 모델 설정을 불러오지 못했어요.",
            }),
          });
      });
    return () => {
      live = false;
    };
  }, [key, id, provider]);
  const current = state?.key === key ? state : undefined;
  const pending = Boolean(id && !current);
  const held = useRef<{ key: string; form: HTMLFormElement } | null>(null);
  useEffect(() => {
    if (pending) return;
    const waiting = held.current;
    held.current = null;
    if (waiting?.key === key && waiting.form.isConnected) waiting.form.requestSubmit();
  }, [pending, key]);
  return {
    selection: current?.selection,
    pending,
    submitWhenReady: (form: HTMLFormElement) => {
      held.current = { key, form };
    },
    error: current?.error,
    choose: (selection: ModelSelection) => setState({ key, selection }),
  };
}

function CustomProfiles({
  provider,
  orgId,
  selection,
  onChange,
  disabled,
}: {
  provider: RegisteredProvider;
  orgId: string | null;
  selection: ModelSelection;
  onChange: (value: ModelSelection) => void;
  disabled: boolean;
}) {
  const t = useText();
  const [profiles, setProfiles] = useState<ProviderProfile[]>();
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let live = true;
    void p2
      .customProviderProfilesList(provider.id, orgId)
      .then((rows) => {
        if (live) setProfiles(rows ?? []);
      })
      .catch((cause) => {
        if (live)
          setFailure(
            errorMessage(cause, {
              en: "Could not load profiles.",
              ko: "프로필 목록을 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      live = false;
    };
  }, [provider.id, orgId]);
  const active = profiles?.find((profile) => profile.isActive);
  const pinned = profiles?.find((profile) => profile.id === selection.customProfileId);
  const shouldShowProfiles =
    profiles && (profiles.length > 1 || !active || selection.customProfileId);
  const selectedProfile = selection.customProfileId ? pinned : active;
  return (
    <div className="composer-profile-row">
      <ErrorLine>{failure}</ErrorLine>
      {shouldShowProfiles && (
        <Select
          label={t("Custom profile", "커스텀 프로필")}
          value={selection.customProfileId ?? ""}
          disabled={disabled || !profiles.length}
          onValueChange={(id) => onChange({ ...selection, customProfileId: id || undefined })}
          options={[
            {
              value: "",
              label: active
                ? t("Default profile · {profile}", "기본 프로필 · {profile}", {
                    profile: active.label,
                  })
                : t("Choose profile", "프로필 선택"),
              disabled: !active,
            },
            ...profiles.map((profile) => ({ value: profile.id, label: profile.label })),
          ]}
        />
      )}
      {profiles && !selectedProfile && (
        <ErrorLine>
          {t(
            "Choose a profile available in this organization.",
            "이 조직에서 사용할 수 있는 프로필을 선택해 주세요.",
          )}
        </ErrorLine>
      )}
      {pinned && (
        <StatusBadge tone="info">{t("Pinned profile in use", "고정 프로필 적용 중")}</StatusBadge>
      )}
      <p className="composer-profile-hint">
        {t(
          "Changing the global default profile keeps runs in progress going.",
          "전역 기본 프로필을 변경해도 진행 중인 실행은 유지돼요.",
        )}
      </p>
      {!provider.capabilities.supportsVision && (
        <output>
          {t("No Vision · Cannot read images.", "Vision 미지원 · 이미지를 읽을 수 없어요.")}
        </output>
      )}
      {!provider.capabilities.supportsCodeMode && (
        <output>
          {t(
            "No Code Mode · Runs tools one step at a time.",
            "Code Mode 미지원 · 도구를 한 단계씩 실행해요.",
          )}
        </output>
      )}
    </div>
  );
}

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
  const request = call("model_catalog", { provider }).catch((error) => {
    catalogs.delete(cacheKey);
    throw error;
  });
  catalogs.set(cacheKey, request);
  return request;
}

const fallbackModelLabels: Record<string, string> = { opus: "Opus", "gpt-6-astra": "Astra" };

function getModelOptions(t: Text, models: ModelChoice[] | null, model: string) {
  const options = [{ value: "", label: t("Auto", "자동") }];
  if (model && !models?.some((m) => m.id === model)) {
    const label = fallbackModelLabels[model];
    options.push({ value: model, label: typeof label === "string" ? label : model });
  }
  return [...options, ...(models || []).map((m) => ({ value: m.id, label: m.name }))];
}

function getEffortName(t: Text, effort: string) {
  if (effort) return effort.charAt(0).toUpperCase() + effort.slice(1);
  return t("Auto", "자동");
}

export function ModelSettings({
  provider,
  model,
  effort,
  customProviderId,
  customProfileId,
  enableCodeMode,
  orgId = null,
  newChat = false,
  disabled = false,
  compact = false,
  openRequest = 0,
  pinnedProfileId = null,
  onChange,
}: ModelSelection & {
  provider: Provider;
  orgId?: string | null;
  newChat?: boolean;
  disabled?: boolean;
  compact?: boolean;
  openRequest?: number;
  pinnedProfileId?: string | null;
  onChange: (selection: ModelSelection) => void;
}) {
  const t = useText();
  const [expanded, setExpanded] = useState(!!openRequest);
  const [seenRequest, setSeenRequest] = useState(openRequest);
  if (seenRequest !== openRequest) {
    setSeenRequest(openRequest);
    if (openRequest) setExpanded(true);
  }
  const [providers, setProviders] = useState<RegisteredProvider[]>([]);
  const [providerError, setProviderError] = useState("");
  useEffect(() => {
    if (!compact || (!expanded && !customProviderId) || !p2Available()) return;
    let live = true;
    void p2
      .customProvidersList()
      .then((rows) => {
        if (!live) return;
        setProviders(rows ?? []);
        setProviderError("");
      })
      .catch((cause) => {
        if (live)
          setProviderError(
            errorMessage(cause, {
              en: "Could not load providers.",
              ko: "제공자 목록을 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      live = false;
    };
  }, [expanded, compact, customProviderId]);
  const custom = providers.find((item) => item.id === customProviderId);
  const { status: profilesStatus } = useRunnerProfiles();
  const hide = useHide();
  const { effectiveProfile } = runnerProfileSelection(
    profilesStatus?.providers?.[provider],
    hide,
    pinnedProfileId,
  );
  const activeProfileKey = effectiveProfile?.id ?? "";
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
          if (seq === seqRef.current)
            setError(
              errorMessage(e, {
                en: "Could not load model settings.",
                ko: "모델 설정을 불러오지 못했어요.",
              }),
            );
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
  const efforts =
    models
      ?.find((item) => item.id === model)
      ?.efforts.filter((value) => typeof value === "string") ?? [];
  function change(selection: ModelSelection) {
    if (!selection.customProviderId) {
      writeStored(`my-agent.model.${provider}`, selection.model);
      writeStored(`my-agent.effort.${provider}`, selection.effort);
    }
    onChange(enableCodeMode === undefined ? selection : { ...selection, enableCodeMode });
  }
  const macOnly = t(
    "Choosing a model is available in the Mac app.",
    "모델 선택은 Mac 앱에서 이용할 수 있어요.",
  );
  const checkingModels = t("Checking the model list", "모델 목록 확인 중");
  function renderCatalogStatus() {
    if (!nativeWorkspace)
      return (
        <span className="model-status" title={macOnly} aria-label={macOnly}>
          ⓘ
        </span>
      );
    if (error)
      return (
        <ErrorLine>
          {t("Could not load the list.", "목록을 불러오지 못했어요.")}{" "}
          <Button
            variant="link"
            size="xs"
            type="button"
            title={error}
            onClick={() => void loadCatalog(provider, activeProfileKey)}
          >
            {t("Try again", "다시 시도")}
          </Button>
        </ErrorLine>
      );
    if (models) return null;
    return (
      <output
        className="model-status"
        data-inline="span"
        aria-label={checkingModels}
        title={checkingModels}
      >
        …
      </output>
    );
  }

  const effortOptions = [
    { value: "", label: t("Auto", "자동") },
    ...(effort && !efforts.includes(effort) ? [{ value: effort, label: effort }] : []),
    ...efforts.map((value) => ({ value, label: value })),
  ];
  const controls = (
    <div className="model-settings">
      <div className="model-setting">
        <Select
          label={t("Choose model", "모델 선택")}
          value={model}
          disabled={disabled || !models}
          onValueChange={(value) => change({ model: value, effort: "" })}
          options={getModelOptions(t, models, model)}
        />
      </div>
      <div className="model-setting">
        <Select
          label={t("Choose effort", "에포트 선택")}
          value={effort}
          disabled={disabled || !efforts.length}
          onValueChange={(value) => change({ model, effort: value })}
          options={effortOptions}
        />
      </div>
      {renderCatalogStatus()}
    </div>
  );
  if (!compact) return controls;
  const modelName =
    (customProviderId && [custom?.label ?? t("Custom", "커스텀"), model].join(" · ")) ||
    models?.find((item) => item.id === model)?.name ||
    ({ opus: "Opus", "gpt-6-astra": "GPT-6 Astra" }[model] ?? model) ||
    t("Auto", "자동");
  const effortName = getEffortName(t, effort);
  const shouldShowCodeMode = provider === "claude" && (newChat || enableCodeMode);
  return (
    <Popover open={expanded} onOpenChange={setExpanded}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="composer-model-trigger"
          disabled={disabled}
          aria-label={t(
            "Model and effort: {model}, {effort}",
            "모델 및 에포트: {model}, {effort}",
            {
              model: modelName,
              effort: effortName,
            },
          )}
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
        aria-label={t("Model and effort settings", "모델 및 에포트 설정")}
      >
        <ErrorLine>{providerError}</ErrorLine>
        {(providers.length > 0 || customProviderId) && (
          <Select
            label={t("Model provider", "모델 제공자")}
            value={customProviderId ?? ""}
            disabled={disabled}
            onValueChange={(id) => {
              const next = providers.find((item) => item.id === id);
              if (next) change({ customProviderId: next.id, model: next.defaultModel, effort: "" });
              else if (!id) change(savedModelSelection(provider));
            }}
            options={[
              { value: "", label: providerName(provider, true) },
              ...providers.map((item) => ({ value: item.id, label: item.label })),
            ]}
          />
        )}
        {custom && (
          <CustomProfiles
            key={JSON.stringify([custom.id, orgId])}
            provider={custom}
            orgId={orgId}
            selection={{ model, effort, customProviderId, customProfileId, enableCodeMode }}
            onChange={change}
            disabled={disabled}
          />
        )}
        {customProviderId ? (
          <label className="model-setting">
            {t("Model ID", "모델 ID")}
            <Input
              aria-label={t("Model ID", "모델 ID")}
              disabled={disabled}
              value={model}
              placeholder={custom?.defaultModel}
              maxLength={150}
              onChange={(event) =>
                change({ customProviderId, customProfileId, model: event.target.value, effort })
              }
            />
          </label>
        ) : (
          <>
            <div className="composer-settings-labels">
              <span>{t("Model", "모델")}</span>
              <span>{t("Effort", "에포트")}</span>
            </div>
            {controls}
            {shouldShowCodeMode && (
              <Checkbox
                className="composer-profile-hint"
                checked={!!enableCodeMode}
                disabled={disabled || !newChat}
                onChange={(checked) => onChange({ model, effort, enableCodeMode: checked })}
              >
                {t("Code Mode · Fixed once the chat starts", "Code Mode · 대화 시작 후 고정")}
              </Checkbox>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
