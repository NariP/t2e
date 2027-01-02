import type { Text } from "@/features/organizations/language";
import { currentText } from "@/lib/translation";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { formatNumber } from "./format.ts";

import type { Provider } from "./providers";
export type { Provider };
export type TokenUsage = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteHour: number;
  output: number;
};
export type UsageRow = {
  date: string;
  provider: Provider;
  model: string;
  tokens: TokenUsage;
  requests: number;
  sessions: number;
  estimatedUsd: number | null;
  hasUnpriced?: boolean;
  appTokens?: TokenUsage;
  appRequests?: number;
  appUsd?: number | null;
};
export type UsageProfileRow = {
  key: string;
  kind: "profile" | "legacy" | "terminal";
  provider: Provider | null;
  profileId: string | null;
  label: string;
  orgId: string | null;
  tokens: TokenUsage;
  requests: number;
  sessions: number;
  estimatedUsd: number | null;
  hasUnpriced?: boolean;
};
export type UsageCacheAlert = {
  entity: string;
  targetId: string;
  reason: string;
  turns: number;
  cacheHitRate?: number | null;
};
export type UsageTurn1Alert = {
  runner: string;
  sessionId: string;
  botId?: string | null;
  projectId?: string | null;
  inputTokens: number;
  totalInputTokens: number;
};
export type UsageRecommendation = {
  severity: string;
  category: string;
  targetId: string;
  message: string;
};
export type UsageInsights = {
  windowStart?: number;
  windowEnd?: number;
  cacheHitRate?: number | null;
  cacheAlerts?: UsageCacheAlert[];
  turn1Alerts?: UsageTurn1Alert[];
  recommendations?: UsageRecommendation[];
};
export type UsageReport = {
  collectedAt: string;
  startDate: string;
  today: string;
  rows: UsageRow[];
  profiles?: UsageProfileRow[];
  filesScanned: number;
  warnings: string[];
  claudeFound: boolean;
  codexFound: boolean;
  pricingDate: string;
  insights?: UsageInsights;
};
export const tokenTotal = (t: TokenUsage) =>
  t.input + t.cacheRead + t.cacheWrite + t.cacheWriteHour + t.output;
export const shortNumber = (n: number) =>
  new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
export const dollars = (n: number) =>
  formatNumber(n, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 2,
  });
export function estimateLabel(t: Text, cost: number | null, partial = false) {
  if (cost === null) return t("No price set", "단가 미등록");
  return partial
    ? t("{cost} · priced models only", "{cost} · 가격 확인 모델만", { cost: dollars(cost) })
    : dollars(cost);
}
export function summary(rows: UsageRow[]) {
  return rows.reduce(
    (s, r) => ({
      total: s.total + tokenTotal(r.tokens),
      input: s.input + r.tokens.input,
      cached: s.cached + r.tokens.cacheRead,
      writes: s.writes + r.tokens.cacheWrite + r.tokens.cacheWriteHour,
      output: s.output + r.tokens.output,
      cost: s.cost + (r.estimatedUsd ?? 0),
      priced: s.priced + (r.estimatedUsd === null ? 0 : 1),
      unpriced: s.unpriced + (r.estimatedUsd === null || r.hasUnpriced ? 1 : 0),
      requests: s.requests + r.requests,
      appTotal: s.appTotal + (r.appTokens ? tokenTotal(r.appTokens) : 0),
      appCost: s.appCost + (r.appUsd ?? 0),
      appRequests: s.appRequests + (r.appRequests ?? 0),
    }),
    {
      total: 0,
      input: 0,
      cached: 0,
      writes: 0,
      output: 0,
      cost: 0,
      priced: 0,
      unpriced: 0,
      requests: 0,
      appTotal: 0,
      appCost: 0,
      appRequests: 0,
    },
  );
}
export async function readUsage(): Promise<UsageReport> {
  if (isTauri()) return invoke<UsageReport>("get_usage");
  const res = await fetch("/api/usage", {
    headers: { "X-Local-Client": "t2e" },
  });
  if (!res.ok) {
    const t = currentText();
    throw new Error(
      t(
        "Local usage can't be loaded. Try again in the Mac app.",
        "로컬 사용량을 불러올 수 없습니다. 맥 앱에서 다시 시도해 주세요.",
      ),
    );
  }
  return res.json();
}
