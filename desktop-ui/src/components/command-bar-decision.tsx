import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useText } from "@/features/organizations/language";
import { decisionQuestions, formatDecisionAnswer } from "@/lib/decision-format";
import type { Decision } from "@/lib/ipc.generated";
import { useState } from "react";

export function CommandBarDecision({
  decision,
  enabled,
  busy,
  onInput,
  onAnswer,
}: {
  decision: Decision;
  enabled: boolean;
  busy: boolean;
  onInput: () => void;
  onAnswer: (answer: string) => void;
}) {
  const text = useText();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const disabled = busy || !enabled;
  if (decision.kind === "approval") {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <p className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap text-sm">
          {decision.prompt}
        </p>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer("deny")}>
            {text("Deny", "거절")}
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => onAnswer("approve")}>
            {text("Approve", "승인")}
          </Button>
        </div>
      </div>
    );
  }
  const questions = decisionQuestions(decision) ?? [];
  const hasFreeAnswer = questions.some((question) => !question.options?.length);
  const hasMultipleChoices = decision.questions.some(
    (question) =>
      typeof question === "object" &&
      question !== null &&
      "multiSelect" in question &&
      question.multiSelect === true,
  );
  if (!questions.length || hasFreeAnswer || hasMultipleChoices) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <p className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap text-sm">
          {decision.prompt}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="self-end"
          disabled={disabled}
          onClick={onInput}
        >
          {text("Type an answer", "직접 입력")}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto text-sm">
        {questions.map(({ question, options }, index) => (
          <div key={question} className="flex flex-col gap-1">
            <span>{question}</span>
            <Select
              compact
              label={text("Choose answer {number}", "답변 {number} 선택", { number: index + 1 })}
              value={answers[question] ?? ""}
              options={(options ?? []).map(({ label }) => ({ value: label, label }))}
              onValueChange={(answer) => setAnswers({ ...answers, [question]: answer })}
            />
          </div>
        ))}
      </div>
      <Button
        size="sm"
        className="self-end"
        disabled={disabled || questions.some(({ question }) => !Object.hasOwn(answers, question))}
        onClick={() => onAnswer(formatDecisionAnswer(true, answers))}
      >
        {text("Answer", "응답")}
      </Button>
    </div>
  );
}
