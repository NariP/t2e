import { useText } from "@/features/organizations/language";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { CheckItem, Choice, Question, Run } from "./workflow";
import { CodeFold, OutputThumb, lines } from "./workflow-parts";

function ChoiceItem({
  item,
  position,
  thread,
  projectId,
  value,
  choose,
  disabled,
}: {
  item: CheckItem;
  position: number;
  thread: string;
  projectId: string;
  value?: Choice;
  choose: (choice: Choice) => void;
  disabled: boolean;
}) {
  const t = useText();
  const thumb = item.thumbnail;
  const choices: [Choice, string][] = [
    ["accept", t("Correct", "맞음")],
    ["redo", t("Redo", "다시")],
    ["skip", t("Leave out", "빼기")],
  ];
  return (
    <li className="flex flex-wrap items-center gap-2">
      {thumb ? (
        <OutputThumb id={item.id} file={thumb} thread={thread} projectId={projectId} />
      ) : (
        <span>{t("No. {position}", "{position}번", { position })}</span>
      )}
      {choices.map(([choice, label]) => (
        <Button
          key={choice}
          size="sm"
          variant={value === choice ? "default" : "outline"}
          aria-pressed={value === choice}
          disabled={disabled}
          onClick={() => choose(choice)}
        >
          {label}
        </Button>
      ))}
    </li>
  );
}

export function CheckPanel({
  run,
  thread,
  projectId,
  disabled,
  answer,
}: {
  run: Run;
  thread: string;
  projectId: string;
  disabled: boolean;
  answer: (picks: Record<string, Choice>) => void;
}) {
  const t = useText();
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const complete = run.items.every((item) => choices[item.id]);
  return (
    <div className="flex flex-col gap-2">
      <ul
        aria-label={t("Items to check", "확인할 항목")}
        className="m-0 flex list-none flex-col gap-2 p-0"
      >
        {run.items.map((item, index) => (
          <ChoiceItem
            key={item.id}
            item={item}
            position={index + 1}
            projectId={projectId}
            thread={thread}
            value={choices[item.id]}
            disabled={disabled}
            choose={(choice) => setChoices((old) => ({ ...old, [item.id]: choice }))}
          />
        ))}
      </ul>
      <Button
        size="sm"
        className="self-start"
        disabled={disabled || !complete}
        onClick={() =>
          answer(
            Object.fromEntries(
              run.items.flatMap((item) => {
                const choice = choices[item.id];
                return choice ? [[item.id, choice]] : [];
              }),
            ),
          )
        }
      >
        {t("Save choices", "선택 저장")}
      </Button>
    </div>
  );
}

function ReviewDetails({ details }: { details?: unknown }) {
  const t = useText();
  const code = (details as { code?: unknown } | null)?.code;
  if (typeof code !== "string")
    return <pre className="my-1 whitespace-pre-wrap font-sans">{lines(details)}</pre>;
  const { code: _, ...rest } = details as Record<string, unknown>;
  return (
    <>
      <CodeFold title={t("Code to run", "실행할 코드")} source={code} open />
      <pre className="my-1 whitespace-pre-wrap font-sans">{lines(rest)}</pre>
    </>
  );
}

export function Approvals({
  rows,
  disabled,
  approve,
}: { rows: Run["approvals"]; disabled: boolean; approve: (ids: string[]) => void }) {
  const t = useText();
  return (
    <>
      {rows.map(({ id, review }) => (
        <div key={id}>
          <strong>{review.title}</strong>
          <ReviewDetails details={review.details} />
          <Button size="sm" disabled={disabled} onClick={() => approve([id])}>
            {t("Approve", "승인")}
          </Button>
        </div>
      ))}
      {rows.length > 1 && (
        <Button
          size="sm"
          className="self-start"
          disabled={disabled}
          onClick={() => approve(rows.map(({ id }) => id))}
        >
          {t("Approve all {count}", "{count}개 모두 승인", { count: rows.length })}
        </Button>
      )}
    </>
  );
}

export function AskPanel({
  question,
  disabled,
  reply,
}: {
  question: Question;
  disabled: boolean;
  reply: (value: string) => void;
}) {
  const t = useText();
  const [text, setText] = useState("");
  const value = text.trim();
  if (question.type === "choice")
    return (
      <div className="flex flex-col gap-2">
        <strong>{question.text}</strong>
        <div className="flex flex-wrap gap-2">
          {question.choices.map((choice) => (
            <Button
              key={choice}
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => reply(choice)}
            >
              {choice}
            </Button>
          ))}
        </div>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (value && !disabled) reply(value);
      }}
    >
      <strong>{question.text}</strong>
      <div className="flex gap-2">
        <Input
          aria-label={question.text}
          className="min-w-0 flex-1"
          inputMode={question.type === "number" ? "decimal" : undefined}
          placeholder={question.type === "file" ? t("File path", "파일 경로") : undefined}
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
        />
        <Button size="sm" type="submit" disabled={disabled || !value}>
          {t("Send", "보내기")}
        </Button>
      </div>
    </form>
  );
}
