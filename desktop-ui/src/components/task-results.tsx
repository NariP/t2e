import { type Text, useText } from "@/features/organizations/language";
import { currentText } from "@/lib/translation";
import type { Session } from "@/lib/workspace";

type Reports = Session["messages"][number]["reports"];

export function TaskResults({ reports }: { reports?: Reports }) {
  const t = useText();
  if (!reports?.length) return null;
  return (
    <>
      {reports.map((result, index) => (
        <details
          key={`${result.child}-${index}`}
          className="task-result mb-2 rounded-md border px-3 py-2"
        >
          <summary className="cursor-pointer break-words text-sm">
            {t("Original result · {title}", "결과 원문 · {title}", { title: result.title })}
            {result.status && ` · ${result.status}`}
          </summary>
          {result.branch && (
            <p>
              {t("Task branch · {branch}", "작업 브랜치 · {branch}", { branch: result.branch })}
            </p>
          )}
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words">
            {result.body}
          </pre>
        </details>
      ))}
    </>
  );
}

export function waitingLabel(
  session: { status: string; reporting?: boolean },
  last?: { internal?: boolean; text: string },
  t: Text = currentText(),
) {
  return session.status === "queued"
    ? t(
        "Waiting in line because the limit for running at once is reached…",
        "동시에 돌릴 수 있는 수가 차서 순서를 기다리는 중이에요…",
      )
    : thinkingLabel(t, last, session.reporting);
}
function finishedTasksLabel(t: Text, count: string | undefined) {
  if (!count || count === "1")
    return t("The task is done. Summarizing the results…", "task가 끝났어요. 결과를 정리하는 중…");
  return t(
    "{count} tasks are done. Summarizing the results…",
    "task {count}개가 끝났어요. 결과를 정리하는 중…",
    { count },
  );
}
function thinkingLabel(t: Text, last?: { internal?: boolean; text: string }, reporting?: boolean) {
  if (reporting) return t("Summarizing the results…", "결과를 정리하는 중…");
  if (last?.internal && /^\[봇 보고\]/.test(last.text))
    return finishedTasksLabel(t, /(\d+)건/.exec(last.text)?.[1]);
  if (last?.internal && /^\[맡긴 알림\]/.test(last.text))
    return t(
      "Reading new notifications and sorting out to-dos…",
      "새 알림을 읽고 할 일을 정리하는 중…",
    );
  return t("Thinking…", "생각하는 중…");
}
