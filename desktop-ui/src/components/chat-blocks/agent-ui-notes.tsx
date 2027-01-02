import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";

export type StepStatus = "done" | "current" | "todo" | "failed";

export const stepMarks: Record<StepStatus, string | undefined> = {
  done: "✓",
  current: undefined,
  todo: undefined,
  failed: "!",
};

const stepLabels = (t: Text): Record<StepStatus, string> => ({
  done: t("Done", "완료"),
  current: t("In progress", "진행 중"),
  todo: t("Scheduled", "예정"),
  failed: t("Failed", "실패"),
});

export function StepStateLabel({ status }: { status: StepStatus }) {
  const t = useText();
  return <span className="sr-only">{stepLabels(t)[status]}</span>;
}

export function InsertedNote({ withValues = false }: { withValues?: boolean }) {
  const t = useText();
  return (
    <output data-inline="small">
      {withValues
        ? t(
            "Added to the message box. Check the contents and send it.",
            "입력창에 넣었어요. 내용을 확인하고 전송해 주세요.",
          )
        : t(
            "Added to the message box. Check it and send it.",
            "입력창에 넣었어요. 확인하고 전송해 주세요.",
          )}
    </output>
  );
}

export function AgentUiPending() {
  const t = useText();
  return (
    <ErrorLine>
      {t(
        "Checking the screen layout. If it still doesn't appear after writing finishes, ask for it to be written again.",
        "화면 구성을 확인하고 있어요. 작성이 끝난 뒤에도 표시되지 않으면 다시 작성해 달라고 요청해 주세요.",
      )}
    </ErrorLine>
  );
}
