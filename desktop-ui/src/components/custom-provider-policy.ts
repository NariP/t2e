import type { Text } from "@/features/organizations/language";
import { type ProviderKind, type RegisteredProvider, validVaultAlias } from "@/lib/p2-commands";
import { currentText } from "@/lib/translation";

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

export const PROTOCOL_DEFAULT_CAPABILITIES: Record<ProviderProtocol, ProviderCapability[]> = {
  "openai-compatible": ["tools", "vision"],
  "anthropic-api": ["tools", "vision", "codeMode"],
  "ollama-lmstudio": ["local"],
  "lm-studio": ["local"],
};

export function resolveCapabilitiesForProtocol(protocol: ProviderProtocol): ProviderCapability[] {
  return [...PROTOCOL_DEFAULT_CAPABILITIES[protocol]];
}

export function validateCustomProvider(
  draft: Omit<CustomLlmProvider, "id">,
  t: Text = currentText(),
): string | null {
  if (!draft.name.trim()) return t("Enter a provider name.", "제공자 이름을 입력해 주세요.");
  if (!draft.modelId.trim()) return t("Enter a model ID.", "모델 ID를 입력해 주세요.");
  const rawUrl = draft.baseUrl.trim();
  if (!rawUrl) return t("Enter a base URL.", "Base URL을 입력해 주세요.");
  if (!URL.canParse(rawUrl) || !["http:", "https:"].includes(new URL(rawUrl).protocol)) {
    return t(
      "The base URL must start with http:// or https://.",
      "Base URL은 http:// 또는 https:// 주소여야 해요.",
    );
  }
  if (draft.apiKeyVaultAlias && !validVaultAlias(draft.apiKeyVaultAlias)) {
    return t(
      "Instead of an API key, enter a vault alias of up to 64 letters, digits, dots, underscores or hyphens.",
      "API 키 대신 영문, 숫자, 점, 밑줄, 하이픈으로 된 64자 이내의 Vault 별칭을 입력해 주세요.",
    );
  }
  return null;
}

export const kinds: Record<ProviderProtocol, ProviderKind> = {
  "openai-compatible": "open_ai_compatible",
  "anthropic-api": "anthropic_api",
  "ollama-lmstudio": "local_ollama",
  "lm-studio": "local_lm_studio",
};

export function fromNative(item: RegisteredProvider): CustomLlmProvider {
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
