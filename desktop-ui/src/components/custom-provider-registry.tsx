import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { type RegisteredProvider, p2, p2Available, requireP2 } from "@/lib/p2-commands";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type CustomLlmProvider,
  type ProviderCapability,
  type ProviderProtocol,
  fromNative,
  kinds,
  resolveCapabilitiesForProtocol,
  validateCustomProvider,
} from "./custom-provider-policy";
import { CapabilityWarnings } from "./custom-provider-warnings";
import { MultiProfileSwitcher } from "./multi-profile-switcher";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./custom-provider-registry.css";

export {
  PROTOCOL_DEFAULT_CAPABILITIES,
  resolveCapabilitiesForProtocol,
  validateCustomProvider,
} from "./custom-provider-policy";
export type {
  CustomLlmProvider,
  ProviderCapability,
  ProviderProtocol,
} from "./custom-provider-policy";

const STORAGE_KEY = "t2e.custom-llm-providers";

const PROTOCOL_OPTIONS: { value: ProviderProtocol; label: string }[] = [
  { value: "openai-compatible", label: "OpenAI-Compatible" },
  { value: "anthropic-api", label: "Anthropic API" },
  { value: "ollama-lmstudio", label: "Ollama" },
  { value: "lm-studio", label: "LM Studio" },
];

const PROTOCOL_LABELS: Record<ProviderProtocol, string> = {
  "openai-compatible": "OpenAI-Compatible",
  "anthropic-api": "Anthropic API",
  "ollama-lmstudio": "Ollama",
  "lm-studio": "LM Studio",
};

const CAPABILITY_META: Record<ProviderCapability, { label: string; tone: StatusTone }> = {
  tools: { label: "Tools", tone: "info" },
  vision: { label: "Vision", tone: "info" },
  codeMode: { label: "Code Mode", tone: "success" },
  local: { label: "Local", tone: "neutral" },
};

const ALL_CAPABILITIES: ProviderCapability[] = ["tools", "vision", "codeMode", "local"];

export function CustomProviderRegistry({
  providers: controlledProviders,
  onChange,
}: {
  providers?: CustomLlmProvider[];
  onChange?: (next: CustomLlmProvider[]) => void;
}) {
  const t = useText();
  const [storedProviders, setStoredProviders] = useState<CustomLlmProvider[]>(() =>
    readStoredJson<CustomLlmProvider[]>(STORAGE_KEY, []),
  );
  const native = controlledProviders === undefined && !onChange && p2Available();
  const [backend, setBackend] = useState(native);
  const [loading, setLoading] = useState(native);
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState<CustomLlmProvider[]>([]);
  const live = native && backend;
  const providers = controlledProviders ?? (live ? registered : storedProviders);

  const updateList = (next: CustomLlmProvider[]) => {
    if (controlledProviders === undefined) {
      setStoredProviders(next);
      writeStoredJson(STORAGE_KEY, next);
    }
    onChange?.(next);
  };

  const [name, setName] = useState("");
  const [protocol, setProtocol] = useState<ProviderProtocol>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:11434/v1");
  const [modelId, setModelId] = useState("");
  const [apiKeyVaultAlias, setApiKeyVaultAlias] = useState("");
  const [capabilities, setCapabilities] = useState<ProviderCapability[]>(() =>
    resolveCapabilitiesForProtocol("openai-compatible"),
  );
  const [error, setError] = useState("");

  useEffect(() => {
    if (!native) return;
    let current = true;
    setLoading(true);
    void p2
      .customProvidersList()
      .then((list) => {
        if (!current) return;
        setBackend(list !== undefined);
        if (list) setRegistered(list.map(fromNative));
      })
      .catch((cause) => {
        if (current)
          setError(
            errorMessage(cause, {
              en: "Could not get the provider list.",
              ko: "제공자 목록을 가져오지 못했어요.",
            }),
          );
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [native]);

  const handleProtocolChange = (nextProtocol: ProviderProtocol) => {
    setProtocol(nextProtocol);
    setCapabilities(resolveCapabilitiesForProtocol(nextProtocol));
    if (nextProtocol === "lm-studio") {
      setBaseUrl("http://127.0.0.1:1234/v1");
    }
    if (nextProtocol === "ollama-lmstudio") {
      setBaseUrl("http://127.0.0.1:11434/v1");
    }
  };

  const toggleCapability = (cap: ProviderCapability, enabled: boolean) => {
    setCapabilities((prev) => {
      if (enabled) return prev.includes(cap) ? prev : [...prev, cap];
      return prev.filter((item) => item !== cap);
    });
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const draft: Omit<CustomLlmProvider, "id"> = {
      name: name.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      modelId: modelId.trim(),
      apiKeyVaultAlias: apiKeyVaultAlias.trim(),
      capabilities,
    };
    const issue = validateCustomProvider(draft, t);
    if (issue) {
      setError(issue);
      return;
    }
    setError("");
    if (busy || (native && loading)) return;
    const id = `cp-${crypto.randomUUID()}`;
    const clear = () => {
      setName("");
      setModelId("");
      setApiKeyVaultAlias("");
    };
    if (!live) {
      updateList([...providers, { id, ...draft }]);
      clear();
      return;
    }
    const local = protocol === "ollama-lmstudio" || protocol === "lm-studio";
    if (!local && !draft.apiKeyVaultAlias) {
      setError(
        t("Outside providers need a vault key alias.", "외부 제공자는 Vault 키 별칭이 필요해요."),
      );
      return;
    }
    setBusy(true);
    let created: RegisteredProvider | undefined;
    void attempt(
      async () => {
        const saved = requireP2(
          await p2.customProviderRegister({
            id,
            label: draft.name,
            kind: kinds[protocol],
            baseUrl: draft.baseUrl,
            defaultModel: draft.modelId,
            capabilities: {
              supportsTools: capabilities.includes("tools"),
              supportsVision: capabilities.includes("vision"),
              supportsCodeMode: capabilities.includes("codeMode"),
              isLocal: local || capabilities.includes("local"),
            },
          }),
        );
        created = saved;
        clear();
        requireP2(
          await p2.customProviderProfileAdd({
            id: crypto.randomUUID(),
            providerId: saved.id,
            label: t("Default", "기본"),
            orgId: null,
            vaultKeyAlias: draft.apiKeyVaultAlias,
          }),
        );
      },
      (cause) => {
        setError(
          created
            ? t(
                "Added the provider but could not save its default profile. Check the alias in profile management and add it again.",
                "제공자를 등록했지만 기본 프로필을 저장하지 못했어요. 프로필 관리에서 별칭을 확인하고 다시 추가해 주세요.",
              )
            : errorMessage(cause, {
                en: "Could not add the provider.",
                ko: "제공자를 등록하지 못했어요.",
              }),
        );
      },
      () => {
        if (created) {
          const item = fromNative(created);
          setRegistered((list) => [...list, item]);
        }
        setBusy(false);
      },
    );
  };

  const handleRemove = (id: string) => {
    if (!live) {
      updateList(providers.filter((item) => item.id !== id));
      return;
    }
    setBusy(true);
    setError("");
    void attempt(
      async () => {
        requireP2(await p2.customProviderDelete(id));
        setRegistered((list) => list.filter((item) => item.id !== id));
      },
      (cause) =>
        setError(
          errorMessage(cause, {
            en: "Could not delete the provider.",
            ko: "제공자를 삭제하지 못했어요.",
          }),
        ),
      () => setBusy(false),
    );
  };

  return (
    <section
      className="settings-section custom-provider-registry"
      aria-label={t("Custom LLM provider registry", "커스텀 LLM 제공자 레지스트리")}
    >
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Custom LLM providers", "커스텀 LLM 제공자")}</h3>
          <p className="settings-hint">
            {t(
              "Add OpenAI-Compatible, Anthropic API or Ollama / LM Studio endpoints. API keys connect only through a vault alias, never as plain text.",
              "OpenAI-Compatible, Anthropic API, Ollama / LM Studio 엔드포인트를 등록합니다. API 키는 평문 대신 금고(Vault) 별칭으로만 연결됩니다.",
            )}
          </p>
        </div>
      </div>
      <div className="settings-card divide-y divide-border overflow-hidden">
        {providers.length > 0 ? (
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {providers.map((item) => {
              const supportsCodeMode = item.capabilities.includes("codeMode");
              return (
                <li key={item.id} className="custom-provider-item">
                  <div className="custom-provider-item-top">
                    <div className="custom-provider-identity">
                      <strong>{item.name}</strong>
                      <StatusBadge tone="neutral">{PROTOCOL_LABELS[item.protocol]}</StatusBadge>
                      <code>{item.modelId}</code>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon-xs"
                      aria-label={t("Delete {name}", "{name} 삭제", { name: item.name })}
                      disabled={busy}
                      onClick={() => handleRemove(item.id)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  <div className="custom-provider-meta">
                    <span>{item.baseUrl}</span>
                    {item.apiKeyVaultAlias && (
                      <span>
                        {"Vault:" as const} {item.apiKeyVaultAlias}
                      </span>
                    )}
                  </div>
                  <div className="custom-provider-caps">
                    {item.capabilities.map((cap) => {
                      const meta = CAPABILITY_META[cap];
                      return (
                        <StatusBadge key={cap} tone={meta.tone}>
                          {meta.label}
                        </StatusBadge>
                      );
                    })}
                    {!supportsCodeMode && (
                      <StatusBadge tone="warning">
                        {t(
                          "No Code Mode · Limited chat/tool mode",
                          "Code Mode 미지원 · 채팅/도구 제한 모드",
                        )}
                      </StatusBadge>
                    )}
                  </div>
                  {live && (
                    <>
                      <CapabilityWarnings providerId={item.id} />
                      <MultiProfileSwitcher
                        runner={item.name}
                        providerId={item.id}
                        disabled={busy}
                      />
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="settings-row">
            <p className="settings-hint">
              {native && loading
                ? t("Loading providers…", "제공자를 불러오는 중…")
                : t("No custom providers yet.", "등록된 커스텀 제공자가 없어요.")}
            </p>
          </div>
        )}
        <form className="custom-provider-form" onSubmit={handleAdd}>
          <div className="custom-provider-grid">
            <label className="custom-provider-field">
              <span>{t("Display name", "표시 이름")}</span>
              <Input
                value={name}
                placeholder={t("e.g. Local Ollama", "예: Local Ollama")}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="custom-provider-field">
              <span>{t("Protocol", "프로토콜")}</span>
              <Select
                label={t("Custom provider protocol", "커스텀 제공자 프로토콜")}
                value={protocol}
                onValueChange={(value) => handleProtocolChange(value as ProviderProtocol)}
                options={PROTOCOL_OPTIONS}
              />
            </div>
            <label className="custom-provider-field">
              <span>{"Base URL" as const}</span>
              <Input
                value={baseUrl}
                placeholder={"https://api.example.invalid/v1" as const}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </label>
            <label className="custom-provider-field">
              <span>{t("Model ID", "모델 ID")}</span>
              <Input
                value={modelId}
                placeholder={t("e.g. qwen2.5-coder:32b", "예: qwen2.5-coder:32b")}
                onChange={(e) => setModelId(e.target.value)}
              />
            </label>
            <label className="custom-provider-field">
              <span>
                {t("Vault key alias (optional for local)", "Vault 키 별칭 (로컬은 선택)")}
              </span>
              <Input
                value={apiKeyVaultAlias}
                placeholder={t("e.g. team.model", "예: team.model")}
                onChange={(e) => setApiKeyVaultAlias(e.target.value)}
              />
            </label>
          </div>
          <div className="custom-provider-cap-checks">
            <span>{t("Supported features", "지원 기능")}</span>
            <div className="custom-provider-check-row">
              {ALL_CAPABILITIES.map((cap) => (
                <Checkbox
                  key={cap}
                  checked={capabilities.includes(cap)}
                  onChange={(checked) => toggleCapability(cap, checked)}
                >
                  {CAPABILITY_META[cap].label}
                </Checkbox>
              ))}
            </div>
          </div>
          <ErrorLine>{error}</ErrorLine>
          <div className="custom-provider-submit">
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy || (native && loading)}
            >
              {t("Add custom provider", "커스텀 제공자 추가")}
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
