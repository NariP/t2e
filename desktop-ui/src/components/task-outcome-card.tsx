import { type Text, useText } from "@/features/organizations/language";
import { withKeys } from "@/lib/keys";
import type { Session } from "@/lib/workspace";
import { memo, useState } from "react";

type Outcome = NonNullable<Session["settingsHistory"][number]["outcome"]>;

const statusLabels = (t: Text): Record<string, string> => ({
  completed: t("Reported done", "완료 보고"),
  partial: t("Early answer", "먼저 답"),
  incomplete: t("Reported unfinished", "미완료 보고"),
  needs_input: t("Needs input", "입력 필요"),
});

const evidenceLabels = (t: Text): Record<string, string> => ({
  direct: t("Checked directly", "직접 확인"),
  inferred: t("Inferred", "추정"),
});

function formatBasis(t: Text, outcome: Outcome): string | null {
  if (!outcome.basis) return null;
  const label = evidenceLabels(t)[outcome.evidenceKind ?? ""] ?? t("Basis", "근거");
  return `${label} · ${outcome.basis}`;
}

function formatCounts(t: Text, counts: Outcome["counts"]): string | null {
  if (!counts) return null;
  const base = t(
    "Found {found} · Included {included} · Excluded {excluded}",
    "전체 {found}건 · 포함 {included}건 · 제외 {excluded}건",
    { found: counts.found, included: counts.included, excluded: counts.excluded },
  );
  return counts.excludedReason ? `${base} (${counts.excludedReason})` : base;
}

export const TaskOutcomeCard = memo(function TaskOutcomeCard({
  outcome,
  defaultOpen,
}: { outcome: Outcome; defaultOpen: boolean }) {
  const t = useText();
  const [open, setOpen] = useState(defaultOpen);
  const titlePrefix = statusLabels(t)[outcome.status] ?? t("Task result", "작업 결과");
  const headline = outcome.summary || outcome.answer || "";
  const basisLine = formatBasis(t, outcome);
  const countsLine = formatCounts(t, outcome.counts);
  const hasAnswerDetail = Boolean(outcome.answer && outcome.answer !== outcome.summary);

  return (
    <details
      className="work-activities"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{headline ? `${titlePrefix} · ${headline}` : titlePrefix}</summary>
      {open && (
        <div className="grid gap-1.5 pt-1 text-xs">
          {hasAnswerDetail && <p>{outcome.answer}</p>}
          {basisLine && (
            <p className="text-muted-foreground">
              {t("Basis: {basis}", "근거: {basis}", { basis: basisLine })}
            </p>
          )}
          {countsLine && (
            <p className="text-muted-foreground">
              {t("Counts: {counts}", "집계: {counts}", { counts: countsLine })}
            </p>
          )}
          {!!outcome.evidence?.length && (
            <ul className="m-0 list-disc pl-4">
              {withKeys(outcome.evidence, (item) => item).map(({ key, item }) => (
                <li key={key}>{item}</li>
              ))}
            </ul>
          )}
          {!!outcome.caveats?.length && (
            <div>
              <strong className="text-xs">{t("Limits of the check", "확인 한계")}</strong>
              <ul className="m-0 list-disc pl-4 text-muted-foreground">
                {withKeys(outcome.caveats, (item) => item).map(({ key, item }) => (
                  <li key={key}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {!!outcome.remaining?.length && (
            <div>
              <strong className="text-xs">{t("Remaining work", "남은 일")}</strong>
              <ul className="m-0 list-disc pl-4 text-muted-foreground">
                {withKeys(outcome.remaining, (item) => item).map(({ key, item }) => (
                  <li key={key}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </details>
  );
});
