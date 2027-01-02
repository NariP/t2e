import type { Session } from "./workspace";
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
export function contextUsage(usage: unknown) {
  const data = object(usage);
  const context = object(data.context);
  const last = object(data.last);
  const used = number(context.usedTokens) ?? number(last.totalTokens);
  const rawLimit = number(context.windowTokens) ?? number(data.modelContextWindow);
  const limit = rawLimit && rawLimit > 0 ? rawLimit : null;
  return {
    used,
    limit,
    percent:
      used !== null && limit !== null ? Math.min(100, Math.round((used / limit) * 100)) : null,
  };
}
export function cacheRate(usage: unknown): number | null {
  const data = object(usage);
  const last = object(data.last);
  const read = number(data.cache_read_input_tokens);
  if (read !== null) {
    const total =
      read + (number(data.cache_creation_input_tokens) ?? 0) + (number(data.input_tokens) ?? 0);
    return total > 0 ? Math.round((read / total) * 100) : null;
  }
  const source = Object.keys(last).length ? last : data;
  const cached = number(source.cachedInputTokens);
  const input = number(source.inputTokens);
  return cached !== null && input ? Math.min(100, Math.round((cached / input) * 100)) : null;
}
export function isCompacting(
  session?: Partial<Pick<Session, "activities" | "status">> & { compacting?: boolean },
) {
  if (session?.compacting !== undefined) return session.compacting;
  if (!session?.activities || !["running", "waiting", "queued"].includes(session.status ?? ""))
    return false;
  for (let i = session.activities.length - 1; i >= 0; i--) {
    const detail = session.activities[i]?.detail;
    if (detail === "t2e:compaction:start") return true;
    if (detail === "t2e:compaction:end") return false;
  }
  return false;
}
