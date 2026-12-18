import { withKeys } from "@/lib/keys";
import type { Session } from "@/lib/workspace";
import { memo, useState } from "react";

type Outcome = NonNullable<Session["settingsHistory"][number]["outcome"]>;

const STATUS_LABELS: Record<string, string> = {
  completed: "완료 보고",
  partial: "먼저 답",
  incomplete: "미완료 보고",
  needs_input: "입력 필요",
};

const EVIDENCE_LABELS: Record<string, string> = {
  direct: "직접 확인",
  inferred: "추정",
};

function formatBasis(outcome: Outcome): string | null {
  if (!outcome.basis) return null;
  const label = EVIDENCE_LABELS[outcome.evidenceKind ?? ""] ?? "근거";
  return `${label} · ${outcome.basis}`;
}

function formatCounts(counts: Outcome["counts"]): string | null {
  if (!counts) return null;
  const base = `전체 ${counts.found}건 · 포함 ${counts.included}건 · 제외 ${counts.excluded}건`;
  return counts.excludedReason ? `${base} (${counts.excludedReason})` : base;
}

export const TaskOutcomeCard = memo(function TaskOutcomeCard({
  outcome,
  defaultOpen,
}: { outcome: Outcome; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const titlePrefix = STATUS_LABELS[outcome.status] ?? "작업 결과";
  const headline = outcome.summary || outcome.answer || "";
  const basisLine = formatBasis(outcome);
  const countsLine = formatCounts(outcome.counts);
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
          {basisLine && <p className="text-muted-foreground">근거: {basisLine}</p>}
          {countsLine && <p className="text-muted-foreground">집계: {countsLine}</p>}
          {!!outcome.evidence?.length && (
            <ul className="m-0 list-disc pl-4">
              {withKeys(outcome.evidence, (item) => item).map(({ key, item }) => (
                <li key={key}>{item}</li>
              ))}
            </ul>
          )}
          {!!outcome.caveats?.length && (
            <div>
              <strong className="text-xs">확인 한계</strong>
              <ul className="m-0 list-disc pl-4 text-muted-foreground">
                {withKeys(outcome.caveats, (item) => item).map(({ key, item }) => (
                  <li key={key}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {!!outcome.remaining?.length && (
            <div>
              <strong className="text-xs">남은 일</strong>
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
