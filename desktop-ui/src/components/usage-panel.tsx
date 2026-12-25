import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { useDirectory } from "@/features/organizations/store";
import { formatDateTime, formatNumber } from "@/lib/format";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { providerName } from "@/lib/providers";
import {
  type Provider,
  type UsageReport,
  type UsageRow,
  dollars,
  estimateLabel,
  shortNumber,
  summary,
  tokenTotal,
} from "@/lib/usage";
import { ArrowUpRight, Info, RefreshCw } from "lucide-react";
import { Item } from "./ui/rows";
import { UsageChart } from "./usage-chart";
import { tokenKinds, tokensAndRequests, usageCollected, usageMethod } from "./usage-panel-text";

import { AgentMark } from "@/components/agent-mark";
export { AgentMark } from "@/components/agent-mark";

function usageMetrics(
  t: Text,
  loading: boolean,
  available: boolean,
  usage: ReturnType<typeof summary>,
) {
  if (loading) return { cost: "···", tokens: t("Checking records", "기록 확인 중") };
  if (!available) return { cost: "—", tokens: t("Waiting to connect", "연결 대기") };
  return {
    cost: estimateLabel(t, usage.unpriced && !usage.priced ? null : usage.cost),
    tokens: `${shortNumber(usage.total)} tokens`,
  };
}
export function UsageCard({
  provider,
  rows,
  loading,
  available,
  onDetails,
}: {
  provider: Provider;
  rows: UsageRow[];
  loading: boolean;
  available: boolean;
  onDetails: () => void;
}) {
  const t = useText();
  const s = summary(rows.filter((r) => r.provider === provider));
  const name = providerName(provider, true);
  const share = s.total ? Math.round((s.cached / (s.input + s.cached + s.writes)) * 100) : 0;
  const metrics = usageMetrics(t, loading, available, s);
  return (
    <Item
      variant="outline"
      className={`usage-card ${provider}`}
      onClick={onDetails}
      aria-label={t("View {name} usage details", "{name} 사용량 상세 보기", { name })}
    >
      <div className="usage-card-head">
        <div className="inline-flex items-center gap-2">
          <AgentMark provider={provider} />
          <span>{name}</span>
        </div>
        <ArrowUpRight size={16} className="muted" />
      </div>
      <div className={`metric ${loading ? "pulse" : ""}`}>
        {metrics.cost}
        <span>
          {t("API equivalent", "API 환산액")}
          {s.unpriced > 0 && s.priced > 0 ? ` · ${t("Some models", "일부 모델")}` : ""}
        </span>
      </div>
      <div className="usage-bottom">
        <span>{metrics.tokens}</span>
        <span>
          {s.total
            ? t("Cache {share}%", "캐시 {share}%", { share })
            : t("Based on local records", "로컬 기록 기준")}
        </span>
      </div>
      <div className="mini-meter" aria-hidden="true">
        <span style={{ width: `${share}%` }} />
      </div>
    </Item>
  );
}

export function UsageOverview({
  report,
  loading,
  error,
  refresh,
  expanded = false,
}: {
  report: UsageReport | null;
  loading: boolean;
  error: string;
  refresh: () => void;
  expanded?: boolean;
}) {
  const t = useText();
  const rows = report?.rows ?? [];
  const profileRows = report?.profiles ?? [];
  const hide = useHide();
  const { directory } = useDirectory();
  const orgs = directory?.organizations ?? [];
  const orgName = (orgId: string | null) =>
    orgId ? (orgs.find((o) => o.id === orgId)?.name ?? orgId) : null;
  const hasGemini = rows.some((r) => r.provider === "gemini");
  const total = summary(rows);
  const cost = estimateLabel(t, total.unpriced && !total.priced ? null : total.cost);
  const providers = new Map<string, (typeof rows)[number]["provider"]>();
  for (const r of rows) if (!providers.has(r.model)) providers.set(r.model, r.provider);
  const models = [...providers]
    .map(([model, provider]) => ({
      model,
      provider,
      ...summary(rows.filter((r) => r.model === model)),
    }))
    .sort((a, b) => b.cost - a.cost);
  return (
    <>
      <section className="panel chart-panel">
        <div className="panel-heading">
          <div>
            <h2>
              {expanded ? t("Usage trend", "사용량 추이") : t("My AI usage", "나의 AI 사용량")}{" "}
              <Badge variant="secondary">{t("Last 7 days", "최근 7일")}</Badge>
            </h2>
            <p>
              {t(
                "All accounts · Based on locally recorded tokens",
                "전체 계정 · 로컬에 기록된 토큰 기준",
              )}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={refresh}
            disabled={loading}
            aria-label={t("Refresh usage", "사용량 새로고침")}
          >
            <RefreshCw className={loading ? "spin" : ""} />
          </Button>
        </div>
        {error && (
          <ErrorLine>
            <Info size={16} />
            {error}
          </ErrorLine>
        )}
        {!error && (
          <>
            <div className="chart-summary">
              <strong>{loading && !report ? "···" : cost}</strong>
              <span>
                {t("API-price equivalent", "API 단가 환산액")}
                {total.unpriced > 0 &&
                  total.priced > 0 &&
                  ` · ${t("Priced models only", "가격 확인 모델만")}`}
              </span>
              <div className="chart-legend">
                <span>
                  <i className="legend-claude" />
                  Claude Code
                </span>
                <span>
                  <i className="legend-codex" />
                  Codex
                </span>
                {hasGemini && (
                  <span>
                    <i className="legend-gemini" />
                    Gemini
                  </span>
                )}
              </div>
            </div>
            <UsageChart report={report} rows={rows} />
            {report && (
              <dl className="usage-split" aria-label={t("Where it was used", "어디서 썼는지")}>
                <div>
                  <dt>{t("Used through T2E", "티투이로 쓴 양")}</dt>
                  <dd>
                    <strong>{dollars(total.appCost)}</strong>
                    {total.cost > 0 && ` · ${Math.round((total.appCost / total.cost) * 100)}%`} ·{" "}
                    {tokensAndRequests(
                      t,
                      shortNumber(total.appTotal),
                      total.appRequests,
                      formatNumber(total.appRequests),
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t("Directly in a terminal or elsewhere", "터미널 등에서 직접")}</dt>
                  <dd>
                    <strong>{dollars(Math.max(0, total.cost - total.appCost))}</strong> ·{" "}
                    {tokensAndRequests(
                      t,
                      shortNumber(Math.max(0, total.total - total.appTotal)),
                      Math.max(0, total.requests - total.appRequests),
                      formatNumber(Math.max(0, total.requests - total.appRequests)),
                    )}
                  </dd>
                </div>
              </dl>
            )}
            {profileRows.length > 0 && (
              <div className="usage-profiles">
                <h3>{t("Usage by profile", "프로필별 사용량")}</h3>
                <ul
                  className="usage-profile-list"
                  aria-label={t("Usage by profile", "프로필별 사용량")}
                >
                  {profileRows.map((p) => {
                    const hidden = hidesOrg(hide, p.orgId);
                    const org = hidden ? null : orgName(p.orgId);
                    const label = hidden ? t("Hidden profile", "숨긴 프로필") : p.label;
                    return (
                      <li key={p.key} className="usage-profile-item">
                        <div className="usage-profile-label">
                          {p.provider && <AgentMark provider={p.provider} />}
                          <strong>{label}</strong>
                          {org && <Badge variant="outline">{org}</Badge>}
                          {p.kind === "terminal" && (
                            <Badge variant="secondary">
                              {t("External terminal", "외부 터미널")}
                            </Badge>
                          )}
                        </div>
                        <div className="usage-profile-stats">
                          <strong>{estimateLabel(t, p.estimatedUsd, p.hasUnpriced)}</strong>
                          <span>
                            {tokensAndRequests(
                              t,
                              shortNumber(tokenTotal(p.tokens)),
                              p.requests,
                              formatNumber(p.requests),
                            )}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
        <div className="chart-foot">
          <Info size={13} />
          <span>
            {t(
              "This converts your subscription usage; it isn't an extra charge.",
              "구독 사용량의 환산값이며, 추가 청구 금액이 아니에요.",
            )}
          </span>
        </div>
      </section>
      {expanded && (
        <>
          <div className="token-grid">
            {tokenKinds(t, total).map(([label, value]) => (
              <div className="panel token-stat" key={label}>
                <span>{label}</span>
                <strong>{shortNumber(Number(value))}</strong>
                <small>{formatNumber(Number(value))} tokens</small>
              </div>
            ))}
          </div>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>{t("Usage by model", "모델별 사용 내역")}</h2>
                <p>{t("Last 7 days", "최근 7일")}</p>
              </div>
              <Badge variant="outline">{t("Actual local records", "실제 로컬 기록")}</Badge>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t("Model", "모델")}</th>
                    <th>{t("Input · Cache", "입력·캐시")}</th>
                    <th>{t("Output", "출력")}</th>
                    <th>{t("Requests", "요청 수")}</th>
                    <th>{t("Equivalent cost", "환산액")}</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m) => (
                    <tr key={m.model}>
                      <td>
                        <span className="model-cell">
                          <AgentMark provider={m.provider} />
                          {m.model}
                        </span>
                      </td>
                      <td>{shortNumber(m.input + m.cached + m.writes)}</td>
                      <td>{shortNumber(m.output)}</td>
                      <td>{formatNumber(m.requests)}</td>
                      <td>{estimateLabel(t, m.priced ? m.cost : null, m.unpriced > 0)}</td>
                    </tr>
                  ))}
                  {!models.length && (
                    <tr>
                      <td colSpan={5} className="table-empty">
                        {loading
                          ? t("Loading records.", "기록을 불러오고 있어요.")
                          : t(
                              "No records found for this period.",
                              "이 기간에 확인된 기록이 없습니다.",
                            )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <details className="usage-method">
            <summary>{t("How it's counted", "집계 기준")}</summary>
            <p>{usageMethod(t)}</p>
            <p>
              {usageCollected(
                t,
                report?.pricingDate ?? "—",
                report ? formatDateTime(report.collectedAt) : null,
                report?.filesScanned ?? 0,
              )}
            </p>
            {report?.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </details>
        </>
      )}
    </>
  );
}
