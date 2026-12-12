import { attemptSync } from "@/lib/attempt";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./custom-provider-registry.css";

export type ProviderProtocol = "openai-compatible" | "anthropic-api" | "ollama-lmstudio";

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
};

const PROTOCOL_LABELS: Record<ProviderProtocol, string> = {
  "openai-compatible": "OpenAI-Compatible",
  "anthropic-api": "Anthropic API",
  "ollama-lmstudio": "Ollama / LM Studio",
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
  const parsed = attemptSync(
    () => new URL(rawUrl),
    () => null,
  );
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return "Base URL은 http:// 또는 https:// 주소여야 해요.";
  }
  return null;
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
  const providers = controlledProviders ?? storedProviders;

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

  const handleProtocolChange = (nextProtocol: ProviderProtocol) => {
    setProtocol(nextProtocol);
    setCapabilities(resolveCapabilitiesForProtocol(nextProtocol));
    if (nextProtocol === "ollama-lmstudio" && !baseUrl.includes("127.0.0.1")) {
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
    const id = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    updateList([...providers, { id, ...draft }]);
    setName("");
    setModelId("");
    setApiKeyVaultAlias("");
  };

  const handleRemove = (id: string) => {
    updateList(providers.filter((item) => item.id !== id));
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
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="custom-provider-empty">등록된 커스텀 제공자가 없어요.</p>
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
                { value: "ollama-lmstudio", label: "Ollama / LM Studio" },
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
            <span>Vault 키 별칭 (선택)</span>
            <Input
              value={apiKeyVaultAlias}
              placeholder="예: vault:custom-openai-key"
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
          <Button type="submit" size="sm" variant="outline">
            커스텀 제공자 추가
          </Button>
        </div>
      </form>
    </section>
  );
}
