import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import {
  type ProviderKind,
  type RegisteredProvider,
  p2,
  p2Available,
  requireP2,
  validVaultAlias,
} from "@/lib/p2-commands";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { MultiProfileSwitcher } from "./multi-profile-switcher";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./custom-provider-registry.css";

export type ProviderProtocol =
  | "openai-compatible"
  | "anthropic-api"
  | "ollama-lmstudio"
  | "lm-studio";

export type ProviderCapability = "tools" | "vision" | "codeMode" | "local";

export type CustomLlmProvider = {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  modelId: string;
  apiKeyVaultAlias: string;
  capabilities: ProviderCapability[];
};

const STORAGE_KEY = "t2e.custom-llm-providers";

export const PROTOCOL_DEFAULT_CAPABILITIES: Record<ProviderProtocol, ProviderCapability[]> = {
  "openai-compatible": ["tools", "vision"],
  "anthropic-api": ["tools", "vision", "codeMode"],
  "ollama-lmstudio": ["local"],
  "lm-studio": ["local"],
};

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

export function resolveCapabilitiesForProtocol(protocol: ProviderProtocol): ProviderCapability[] {
  return [...PROTOCOL_DEFAULT_CAPABILITIES[protocol]];
}

export function validateCustomProvider(draft: Omit<CustomLlmProvider, "id">): string | null {
  if (!draft.name.trim()) return "제공자 이름을 입력해 주세요.";
  if (!draft.modelId.trim()) return "모델 ID를 입력해 주세요.";
  const rawUrl = draft.baseUrl.trim();
  if (!rawUrl) return "Base URL을 입력해 주세요.";
  if (!URL.canParse(rawUrl) || !["http:", "https:"].includes(new URL(rawUrl).protocol)) {
    return "Base URL은 http:// 또는 https:// 주소여야 해요.";
  }
  if (draft.apiKeyVaultAlias && !validVaultAlias(draft.apiKeyVaultAlias)) {
    return "API 키 대신 영문, 숫자, 점, 밑줄, 하이픈으로 된 64자 이내의 Vault 별칭을 입력해 주세요.";
  }
  return null;
}

const kinds: Record<ProviderProtocol, ProviderKind> = {
  "openai-compatible": "open_ai_compatible",
  "anthropic-api": "anthropic_api",
  "ollama-lmstudio": "local_ollama",
  "lm-studio": "local_lm_studio",
};

function fromNative(item: RegisteredProvider): CustomLlmProvider {
  const caps = item.capabilities;
  const protocols: Record<ProviderKind, ProviderProtocol> = {
    open_ai_compatible: "openai-compatible",
    anthropic_api: "anthropic-api",
    local_ollama: "ollama-lmstudio",
    local_lm_studio: "lm-studio",
  };
  const capabilities: ProviderCapability[] = [];
  if (caps.supportsTools) capabilities.push("tools");
  if (caps.supportsVision) capabilities.push("vision");
  if (caps.supportsCodeMode) capabilities.push("codeMode");
  if (caps.isLocal) capabilities.push("local");
  return {
    id: item.id,
    name: item.label,
    protocol: protocols[item.kind],
    baseUrl: item.baseUrl,
    modelId: item.defaultModel,
    apiKeyVaultAlias: "",
    capabilities,
  };
}

function CapabilityWarnings({ providerId }: { providerId: string }) {
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void p2
      .customProviderCheckCapabilities(providerId, { tools: true, vision: true, codeMode: true })
      .then(
        (result) => {
          if (live) setWarnings(result ?? []);
        },
        (cause) => {
          if (live) setWarnings([errorMessage(cause, "지원 기능을 확인하지 못했어요.")]);
        },
      );
    return () => {
      live = false;
    };
  }, [providerId]);
  return (
    <>
      {warnings.map((warning) => (
        <output className="custom-provider-desc" key={warning}>
          {warning}
        </output>
      ))}
    </>
  );
}

export function CustomProviderRegistry({
  providers: controlledProviders,
  onChange,
}: {
  providers?: CustomLlmProvider[];
  onChange?: (next: CustomLlmProvider[]) => void;
}) {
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
        if (current) setError(errorMessage(cause, "제공자 목록을 가져오지 못했어요."));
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
    const issue = validateCustomProvider(draft);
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
      setError("외부 제공자는 Vault 키 별칭이 필요해요.");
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
            label: "기본",
            orgId: null,
            vaultKeyAlias: draft.apiKeyVaultAlias,
          }),
        );
      },
      (cause) => {
        setError(
          created
            ? "제공자를 등록했지만 기본 프로필을 저장하지 못했어요. 프로필 관리에서 별칭을 확인하고 다시 추가해 주세요."
            : errorMessage(cause, "제공자를 등록하지 못했어요."),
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
      (cause) => setError(errorMessage(cause, "제공자를 삭제하지 못했어요.")),
      () => setBusy(false),
    );
  };

  return (
    <section
      className="settings-section custom-provider-registry"
      aria-label="커스텀 LLM 제공자 레지스트리"
    >
      <div className="custom-provider-head">
        <div>
          <h3>커스텀 LLM 제공자</h3>
          <p className="custom-provider-desc">
            OpenAI-Compatible, Anthropic API, Ollama / LM Studio 엔드포인트를 등록합니다. API 키는
            평문 대신 금고(Vault) 별칭으로만 연결됩니다.
          </p>
        </div>
      </div>

      {providers.length > 0 ? (
        <ul className="custom-provider-list">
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
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`${item.name} 삭제`}
                    disabled={busy}
                    onClick={() => handleRemove(item.id)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
                <div className="custom-provider-meta">
                  <span>{item.baseUrl}</span>
                  {item.apiKeyVaultAlias && <span>Vault: {item.apiKeyVaultAlias}</span>}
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
                    <StatusBadge tone="warning">Code Mode 미지원 · 채팅/도구 제한 모드</StatusBadge>
                  )}
                </div>
                {live && (
                  <>
                    <CapabilityWarnings providerId={item.id} />
                    <MultiProfileSwitcher runner={item.name} providerId={item.id} disabled={busy} />
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="custom-provider-empty">
          {native && loading ? "제공자를 불러오는 중…" : "등록된 커스텀 제공자가 없어요."}
        </p>
      )}

      <form className="custom-provider-form" onSubmit={handleAdd}>
        <div className="custom-provider-grid">
          <label className="custom-provider-field">
            <span>표시 이름</span>
            <Input
              value={name}
              placeholder="예: Local Ollama"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="custom-provider-field">
            <span>프로토콜</span>
            <Select
              label="커스텀 제공자 프로토콜"
              value={protocol}
              onValueChange={(value) => handleProtocolChange(value as ProviderProtocol)}
              options={[
                { value: "openai-compatible", label: "OpenAI-Compatible" },
                { value: "anthropic-api", label: "Anthropic API" },
                { value: "ollama-lmstudio", label: "Ollama" },
                { value: "lm-studio", label: "LM Studio" },
              ]}
            />
          </div>
          <label className="custom-provider-field">
            <span>Base URL</span>
            <Input
              value={baseUrl}
              placeholder="https://api.example.invalid/v1"
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </label>
          <label className="custom-provider-field">
            <span>모델 ID</span>
            <Input
              value={modelId}
              placeholder="예: qwen2.5-coder:32b"
              onChange={(e) => setModelId(e.target.value)}
            />
          </label>
          <label className="custom-provider-field">
            <span>Vault 키 별칭 (로컬은 선택)</span>
            <Input
              value={apiKeyVaultAlias}
              placeholder="예: team.model"
              onChange={(e) => setApiKeyVaultAlias(e.target.value)}
            />
          </label>
        </div>

        <div className="custom-provider-cap-checks">
          <span>지원 기능</span>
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

        {error && (
          <p role="alert" className="custom-provider-error">
            {error}
          </p>
        )}

        <div className="custom-provider-submit">
          <Button type="submit" size="sm" variant="outline" disabled={busy || (native && loading)}>
            커스텀 제공자 추가
          </Button>
        </div>
      </form>
    </section>
  );
}
