import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDirectory } from "@/features/organizations/store";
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

import { AgentMark } from "@/components/agent-mark";
export { AgentMark } from "@/components/agent-mark";

function usageMetrics(loading: boolean, available: boolean, usage: ReturnType<typeof summary>) {
  if (loading) return { cost: "···", tokens: "기록 확인 중" };
  if (!available) return { cost: "—", tokens: "연결 대기" };
  return {
    cost: estimateLabel(usage.unpriced && !usage.priced ? null : usage.cost),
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
  const s = summary(rows.filter((r) => r.provider === provider));
  const name = providerName(provider, true);
  const share = s.total ? Math.round((s.cached / (s.input + s.cached + s.writes)) * 100) : 0;
  const metrics = usageMetrics(loading, available, s);
  return (
    <Item
      variant="outline"
      className={`usage-card ${provider}`}
      onClick={onDetails}
      aria-label={`${name} 사용량 상세 보기`}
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
        <span>API 환산액{s.unpriced > 0 && s.priced > 0 ? " · 일부 모델" : ""}</span>
      </div>
      <div className="usage-bottom">
        <span>{metrics.tokens}</span>
        <span>{s.total ? `캐시 ${share}%` : "로컬 기록 기준"}</span>
      </div>
      <div className="mini-meter" aria-hidden="true">
        <span style={{ width: `${share}%` }} />
      </div>
    </Item>
  );
}

function Chart({
  report,
  rows,
}: {
  report: UsageReport | null;
  rows: UsageRow[];
}) {
  const today =
    report?.today ??
    new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(`${today}T12:00:00+09:00`);
    date.setUTCDate(date.getUTCDate() - 6 + i);
    const key = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Seoul",
    }).format(date);
    const records = rows.filter((r) => r.date === key);
    return {
      key,
      claude: summary(records.filter((r) => r.provider === "claude")).cost,
      codex: summary(records.filter((r) => r.provider === "codex")).cost,
      gemini: summary(records.filter((r) => r.provider === "gemini")).cost,
    };
  });
  const hasGemini = rows.some((r) => r.provider === "gemini");
  const max = Math.max(1, ...days.map((d) => d.claude + d.codex + d.gemini));
  return (
    <div
      className="usage-chart"
      role="img"
      aria-label={
        hasGemini
          ? "최근 7일 Claude Code·Codex·Gemini의 일별 API 단가 환산액"
          : "최근 7일 Claude Code와 Codex의 일별 API 단가 환산액"
      }
    >
      <div className="chart-y">
        <span>{dollars(max)}</span>
        <span>{dollars(max / 2)}</span>
        <span>$0</span>
      </div>
      <div className="chart-plot">
        <div className="chart-lines">
          <i />
          <i />
          <i />
        </div>
        <div className="chart-bars">
          {days.map((d) => {
            const total = d.claude + d.codex + d.gemini;
            return (
              <div className="chart-day" key={d.key}>
                <div
                  className="bar-track"
                  title={`${d.key} · Claude ${dollars(d.claude)} · Codex ${dollars(d.codex)}${hasGemini ? ` · Gemini ${dollars(d.gemini)}` : ""}`}
                >
                  <div
                    className="stack"
                    style={{
                      height: `${(total / max) * 100}%`,
                      minHeight: total ? 4 : 0,
                    }}
                  >
                    {d.gemini > 0 && <i className="bar-gemini" style={{ flex: d.gemini }} />}
                    <i className="bar-codex" style={{ flex: d.codex }} />
                    <i className="bar-claude" style={{ flex: d.claude }} />
                  </div>
                </div>
                <span className={d.key === today ? "today-label" : ""}>
                  {d.key === today
                    ? "오늘"
                    : `${Number(d.key.slice(5, 7))}.${Number(d.key.slice(8))}`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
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
  const rows = report?.rows ?? [];
  const profileRows = report?.profiles ?? [];
  const hide = useHide();
  const { directory } = useDirectory();
  const orgs = directory?.organizations ?? [];
  const orgName = (orgId: string | null) =>
    orgId ? (orgs.find((o) => o.id === orgId)?.name ?? orgId) : null;
  const hasGemini = rows.some((r) => r.provider === "gemini");
  const total = summary(rows);
  const cost = estimateLabel(total.unpriced && !total.priced ? null : total.cost);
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
              {expanded ? "사용량 추이" : "나의 AI 사용량"}{" "}
              <Badge variant="secondary">최근 7일</Badge>
            </h2>
            <p>전체 계정 · 로컬에 기록된 토큰 기준</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={refresh}
            disabled={loading}
            aria-label="사용량 새로고침"
          >
            <RefreshCw size={15} className={loading ? "spin" : ""} />
          </Button>
        </div>
        {error && (
          <div className="inline-error">
            <Info size={16} />
            {error}
          </div>
        )}
        {!error && (
          <>
            <div className="chart-summary">
              <strong>{loading && !report ? "···" : cost}</strong>
              <span>
                API 단가 환산액{total.unpriced > 0 && total.priced > 0 && " · 가격 확인 모델만"}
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
            <Chart report={report} rows={rows} />
            {report && (
              <dl className="usage-split" aria-label="어디서 썼는지">
                <div>
                  <dt>티투이로 쓴 양</dt>
                  <dd>
                    <strong>{dollars(total.appCost)}</strong>
                    {total.cost > 0 && ` · ${Math.round((total.appCost / total.cost) * 100)}%`} ·{" "}
                    {shortNumber(total.appTotal)} 토큰 · 요청 {total.appRequests.toLocaleString()}회
                  </dd>
                </div>
                <div>
                  <dt>터미널 등에서 직접</dt>
                  <dd>
                    <strong>{dollars(Math.max(0, total.cost - total.appCost))}</strong> ·{" "}
                    {shortNumber(Math.max(0, total.total - total.appTotal))} 토큰 · 요청{" "}
                    {Math.max(0, total.requests - total.appRequests).toLocaleString()}회
                  </dd>
                </div>
              </dl>
            )}
            {profileRows.length > 0 && (
              <div className="usage-profiles">
                <h3>프로필별 사용량</h3>
                <ul className="usage-profile-list" aria-label="프로필별 사용량">
                  {profileRows.map((p) => {
                    const hidden = hidesOrg(hide, p.orgId);
                    const org = hidden ? null : orgName(p.orgId);
                    const label = hidden ? "숨긴 프로필" : p.label;
                    return (
                      <li key={p.key} className="usage-profile-item">
                        <div className="usage-profile-label">
                          {p.provider && <AgentMark provider={p.provider} />}
                          <strong>{label}</strong>
                          {org && <Badge variant="outline">{org}</Badge>}
                          {p.kind === "terminal" && <Badge variant="secondary">외부 터미널</Badge>}
                        </div>
                        <div className="usage-profile-stats">
                          <strong>{estimateLabel(p.estimatedUsd, p.hasUnpriced)}</strong>
                          <span>
                            {shortNumber(tokenTotal(p.tokens))} 토큰 · 요청{" "}
                            {p.requests.toLocaleString()}회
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
          <span>구독 사용량의 환산값이며, 추가 청구 금액이 아니에요.</span>
        </div>
      </section>
      {expanded && (
        <>
          <div className="token-grid">
            {[
              ["일반 입력", total.input],
              ["캐시 읽기", total.cached],
              ["캐시 쓰기", total.writes],
              ["출력", total.output],
            ].map(([label, value]) => (
              <div className="panel token-stat" key={label}>
                <span>{label}</span>
                <strong>{shortNumber(Number(value))}</strong>
                <small>{Number(value).toLocaleString()} tokens</small>
              </div>
            ))}
          </div>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>모델별 사용 내역</h2>
                <p>최근 7일 · Asia/Seoul</p>
              </div>
              <Badge variant="outline">실제 로컬 기록</Badge>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>모델</th>
                    <th>입력·캐시</th>
                    <th>출력</th>
                    <th>요청 수</th>
                    <th>환산액</th>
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
                      <td>{m.requests.toLocaleString()}</td>
                      <td>{estimateLabel(m.priced ? m.cost : null, m.unpriced > 0)}</td>
                    </tr>
                  ))}
                  {!models.length && (
                    <tr>
                      <td colSpan={5} className="table-empty">
                        {loading ? "기록을 불러오고 있어요." : "이 기간에 확인된 기록이 없습니다."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <details className="usage-method">
            <summary>집계 기준</summary>
            <p>
              Claude Code의 메시지별 사용량과 Codex의 누적 토큰 차이를 집계합니다. 중복 기록과 추론
              토큰의 이중 합산을 제외하며, 캐시 읽기·쓰기 단가를 구분합니다. 공식 표준 단가 기준으로
              도구 요금, 속도·지역 가산은 제외합니다. 단가가 확인되지 않은 모델은 합계에서
              제외합니다.
            </p>
            <p>
              단가 확인: {report?.pricingDate ?? "—"} · 마지막 수집:{" "}
              {report
                ? new Date(report.collectedAt).toLocaleString("ko-KR", {
                    timeZone: "Asia/Seoul",
                  })
                : "아직 없음"}{" "}
              · 확인한 로그 {report?.filesScanned ?? 0}개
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
