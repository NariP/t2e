import type { Text } from "@/features/organizations/language";

export const usageChartLabel = (t: Text, hasGemini: boolean) =>
  hasGemini
    ? t(
        "Daily API-price equivalent for Claude Code, Codex and Gemini over the last 7 days",
        "최근 7일 Claude Code·Codex·Gemini의 일별 API 단가 환산액",
      )
    : t(
        "Daily API-price equivalent for Claude Code and Codex over the last 7 days",
        "최근 7일 Claude Code와 Codex의 일별 API 단가 환산액",
      );

export const usageDayLabel = (t: Text, key: string, today: string) =>
  key === today ? t("Today", "오늘") : `${Number(key.slice(5, 7))}.${Number(key.slice(8))}`;

export const tokensAndRequests = (t: Text, tokens: string, requests: number, shown: string) =>
  requests === 1
    ? t("{tokens} tokens · 1 request", "{tokens} 토큰 · 요청 {shown}회", { tokens, shown })
    : t("{tokens} tokens · {shown} requests", "{tokens} 토큰 · 요청 {shown}회", { tokens, shown });

export const tokenKinds = (
  t: Text,
  total: { input: number; cached: number; writes: number; output: number },
): [string, number][] => [
  [t("Regular input", "일반 입력"), total.input],
  [t("Cache reads", "캐시 읽기"), total.cached],
  [t("Cache writes", "캐시 쓰기"), total.writes],
  [t("Output", "출력"), total.output],
];

export const usageMethod = (t: Text) =>
  t(
    "Counts Claude Code's per-message usage and the change in Codex's running token totals. Duplicate records and double-counted reasoning tokens are left out, and cache read and write prices are kept apart. Uses official list prices and leaves out tool fees and speed or region surcharges. Models without a known price are left out of the total.",
    "Claude Code의 메시지별 사용량과 Codex의 누적 토큰 차이를 집계합니다. 중복 기록과 추론 토큰의 이중 합산을 제외하며, 캐시 읽기·쓰기 단가를 구분합니다. 공식 표준 단가 기준으로 도구 요금, 속도·지역 가산은 제외합니다. 단가가 확인되지 않은 모델은 합계에서 제외합니다.",
  );

export const usageCollected = (
  t: Text,
  pricingDate: string,
  collected: string | null,
  files: number,
) =>
  t(
    "Prices checked: {pricing} · Last collected: {collected} · Logs checked: {files}",
    "단가 확인: {pricing} · 마지막 수집: {collected} · 확인한 로그 {files}개",
    { pricing: pricingDate, collected: collected ?? t("Not yet", "아직 없음"), files },
  );
