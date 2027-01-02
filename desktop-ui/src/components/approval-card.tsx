import { GitConnectionCard } from "@/features/organizations/GitConnectionCard";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { withKeys } from "@/lib/keys";
import { questionParts } from "@/lib/question-format";
import type { Approval } from "@/lib/workspace";
import { Check } from "lucide-react";
import { useState } from "react";
import { ApprovalContent } from "./approval-content";
import { LoginCodeCard } from "./chat-blocks/login-code";
import { ProjectCreationCard, localFolders } from "./project-folders";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
function QuestionText({ text }: { text: string }) {
  const { ask, notes } = questionParts(text);
  return (
    <span className="approval-question">
      {ask.map((line) => (
        <span className="approval-ask" key={line}>
          {line}
        </span>
      ))}
      {notes.length > 0 && (
        <ul data-inline="span" className="approval-notes">
          {withKeys(notes, (n) => `${n.label ?? ""}:${n.text}`).map(({ key, item: note }) => (
            <li data-inline="span" key={key}>
              {note.label && <b>{note.label}</b>}
              {note.text}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
const legacyKoreanProjectCreationTitle = "작업용 프로젝트 만들기 · ";
function asksToCreateProject(a: Approval) {
  if (a.kind !== "approval") return false;
  return a.purpose === "createProject" || a.title.startsWith(legacyKoreanProjectCreationTitle);
}
export function ApprovalCard({
  approval: a,
  onAnswer,
  disabled = false,
}: {
  approval: Approval;
  disabled?: boolean;
  onAnswer: (allow: boolean, answers: Record<string, string>) => Promise<void>;
}) {
  const t = useText();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  if (localFolders && asksToCreateProject(a))
    return <ProjectCreationCard key={a.id} decision={a.id} title={a.title} onAnswer={onAnswer} />;
  if (a.kind === "gitConnection")
    return <GitConnectionCard key={a.id} approval={a} onAnswer={onAnswer} />;
  if (a.kind === "loginCode")
    return <LoginCodeCard key={a.id} approval={a} disabled={disabled} onAnswer={onAnswer} />;
  const runGrant = a.kind === "question" ? undefined : a.presentation?.runGrant;
  const locked = pending || disabled;
  const respond = async (allow: boolean, grant?: string) => {
    setPending(true);
    await attempt(
      async () => {
        await onAnswer(allow, grant ? { grant } : answers);
      },
      undefined,
      () => {
        setPending(false);
      },
    );
  };
  return (
    <div className="approval-card">
      <ApprovalContent approval={a} />
      {a.questions?.map((q) => {
        const key = q.id || q.question;
        return (
          <label key={key}>
            {q.header && <small className="approval-header">{q.header}</small>}
            <QuestionText text={q.question} />
            {q.options && (
              <div className="answer-options">
                {q.options.map((o) => (
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    key={o.label}
                    title={o.description}
                    className={answers[key] === o.label ? "selected" : ""}
                    onClick={() => setAnswers((old) => ({ ...old, [key]: o.label }))}
                  >
                    {o.label}
                  </Button>
                ))}
              </div>
            )}
            <Input
              size="sm"
              aria-label={q.question}
              value={answers[key] || ""}
              onChange={(e) => setAnswers((old) => ({ ...old, [key]: e.target.value }))}
            />
          </label>
        );
      })}
      <div className="approval-actions inline-card-actions">
        <Button variant="outline" disabled={locked} onClick={() => void respond(false)}>
          {t("Deny", "거절")}
        </Button>
        <Button
          disabled={
            locked ||
            (a.kind === "question" &&
              a.questions?.some((q) => !answers[q.id || q.question]?.trim()))
          }
          onClick={() => void respond(true)}
        >
          <Check size={14} />
          {a.kind === "question" ? t("Send answer", "답변 보내기") : t("Allow once", "이번만 허용")}
        </Button>
        {runGrant && (
          <Button
            variant="outline"
            disabled={locked}
            title={runGrant}
            onClick={() => void respond(true, "approve_run")}
          >
            {t("Allow for this task", "이 작업 동안 허용")}
          </Button>
        )}
      </div>
      {runGrant && (
        <small className="inline-card-note">
          {t(
            "Allowed for this task without asking again: {grant}",
            "이 작업 동안 허용하면 묻지 않음: {grant}",
            {
              grant: runGrant,
            },
          )}
        </small>
      )}
    </div>
  );
}
