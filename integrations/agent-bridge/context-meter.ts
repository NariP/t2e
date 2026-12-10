
interface ClaudeMessage {
  model: string;
  usage?: {input_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number};
}
export interface ContextSize {
  usedTokens: number;
  windowTokens: number | null;
  model: string;
  source: 'last-request';
}

export function claudeContext(message: ClaudeMessage | null | undefined, modelUsage: Record<string, {contextWindow?: number}> = {}): ContextSize | null {
  const usage = message?.usage;
  if (!message || !usage || !Number.isFinite(usage.input_tokens)) return null;
  const usedTokens = usage.input_tokens + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  const limit = modelUsage[message.model]?.contextWindow;
  return {usedTokens, windowTokens: typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : null, model: message.model, source: 'last-request'};
}
