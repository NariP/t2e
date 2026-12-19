import type { Approval } from "@/lib/workspace";
import { ApprovalContent } from "./approval-content";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function PhoneApprovalCard({
  approval: a,
  disabled,
  answers,
  answer,
  onChange,
}: {
  approval: Approval;
  disabled: boolean;
  answers: Record<string, string>;
  answer: (allow: boolean, answers: Record<string, string>) => void;
  onChange: (key: string, value: string) => void;
}) {
  const hasMissingAnswer = a.questions?.some((q) => !answers[q.id || q.question]?.trim());
  const canApprove = !disabled && !hasMissingAnswer;
  return (
    <article className="tool-card inline-tool-card">
      <ApprovalContent approval={a} phone />
      {a.questions?.map((q) => {
        const key = q.id || q.question;
        return (
          <label key={key}>
            {q.question}
            <Input value={answers[key] || ""} onChange={(e) => onChange(key, e.target.value)} />
            {q.options?.map((o) => (
              <Button
                variant="outline"
                size="sm"
                key={o.label}
                onClick={() => onChange(key, o.label)}
              >
                {o.label}
              </Button>
            ))}
          </label>
        );
      })}
      <div className="inline-card-actions">
        <Button variant="outline" disabled={disabled} onClick={() => void answer(false, {})}>
          거절
        </Button>
        {a.kind !== "question" && a.presentation?.runGrant && (
          <Button
            variant="outline"
            disabled={disabled}
            title={a.presentation.runGrant}
            onClick={() => void answer(true, { grant: "approve_run" })}
          >
            이 작업 동안 허용
          </Button>
        )}
        <Button disabled={!canApprove} onClick={() => void answer(true, answers)}>
          승인·답변
        </Button>
      </div>
    </article>
  );
}
