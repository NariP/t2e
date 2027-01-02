import { useText } from "@/features/organizations/language";
import { resolveOrgScopeBadge } from "./session-banners";
import { percentDelta } from "./suggestions-policy";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";

export type VerificationMetrics = {
  successRate: number;
  correctionRate: number;
  sampleCount?: number;
};

export type PatchVerificationData = {
  id: string;
  title: string;
  before: VerificationMetrics;
  after: VerificationMetrics;
  diffPreview?: string;
  orgScope?: string;
};

export function isVerificationRegressed(data: PatchVerificationData): boolean {
  return (
    data.after.successRate < data.before.successRate ||
    data.after.correctionRate > data.before.correctionRate
  );
}

export function BeforeAfterVerificationCard({
  data,
  busy = false,
  approveLabel,
  dismissLabel,
  onApprove,
  onDismiss,
}: {
  data: PatchVerificationData;
  busy?: boolean;
  approveLabel?: string;
  dismissLabel?: string;
  onApprove?: (data: PatchVerificationData) => void;
  onDismiss?: (data: PatchVerificationData) => void;
}) {
  const t = useText();
  const regressed = isVerificationRegressed(data);
  const scopeBadge = data.orgScope ? resolveOrgScopeBadge(data.orgScope) : null;
  const successDelta = data.after.successRate - data.before.successRate;
  const correctionDelta = data.after.correctionRate - data.before.correctionRate;
  return (
    <section
      className={`before-after-card${regressed ? " is-regressed" : ""}`}
      aria-label={t("Patch check: {title}", "패치 검증: {title}", { title: data.title })}
    >
      <header className="before-after-head">
        <strong>{data.title}</strong>
        {scopeBadge && <StatusBadge tone={scopeBadge.tone}>{scopeBadge.label}</StatusBadge>}
        {regressed ? (
          <StatusBadge tone="warning">
            {t("Rollback advised · Worse results", "롤백 권장 · 성능 하락")}
          </StatusBadge>
        ) : (
          <StatusBadge tone="success">{t("Check passed", "검증 통과")}</StatusBadge>
        )}
      </header>
      <div className="before-after-metrics">
        <div className="before-after-metric">
          <span>{t("Success rate", "성공률")}</span>
          <strong>
            {data.before.successRate}% → {data.after.successRate}%
          </strong>
          <small>{percentDelta(successDelta)}</small>
        </div>
        <div className="before-after-metric">
          <span>{t("Correction rate", "수정률")}</span>
          <strong>
            {data.before.correctionRate}% → {data.after.correctionRate}%
          </strong>
          <small>{percentDelta(correctionDelta)}</small>
        </div>
        {(data.before.sampleCount !== undefined || data.after.sampleCount !== undefined) && (
          <div className="before-after-metric">
            <span>{t("Samples", "표본 수")}</span>
            <strong>
              {t("{before} → {after}", "{before} → {after}건", {
                before: data.before.sampleCount ?? 0,
                after: data.after.sampleCount ?? 0,
              })}
            </strong>
          </div>
        )}
      </div>
      {data.diffPreview && <pre className="before-after-diff">{data.diffPreview}</pre>}
      {(onApprove || onDismiss) && (
        <div className="before-after-actions">
          {onApprove && (
            <Button type="button" size="xs" disabled={busy} onClick={() => onApprove(data)}>
              {approveLabel ??
                (regressed ? t("Apply anyway", "강제 적용") : t("Approve · Apply", "승인 · 적용"))}
            </Button>
          )}
          {onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => onDismiss(data)}
            >
              {dismissLabel ?? t("Ignore", "무시")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
