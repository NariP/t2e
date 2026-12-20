import type { Session } from "@/lib/workspace";

type Reports = Session["messages"][number]["reports"];

export function TaskResults({ reports }: { reports?: Reports }) {
  if (!reports?.length) return null;
  return (
    <>
      {reports.map((result, index) => (
        <details
          key={`${result.child}-${index}`}
          className="task-result mb-2 rounded-md border px-3 py-2"
        >
          <summary className="cursor-pointer break-words text-sm">
            결과 원문 · {result.title}
            {result.status && ` · ${result.status}`}
          </summary>
          {result.branch && <p>작업 브랜치 · {result.branch}</p>}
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
) {
  return session.status === "queued"
    ? "동시에 돌릴 수 있는 수가 차서 순서를 기다리는 중이에요…"
    : thinkingLabel(last, session.reporting);
}
function thinkingLabel(last?: { internal?: boolean; text: string }, reporting?: boolean) {
  if (reporting) return "결과를 정리하는 중…";
  if (last?.internal && /^\[봇 보고\]/.test(last.text)) {
    const n = /(\d+)건/.exec(last.text)?.[1];
    return `task${n && n !== "1" ? ` ${n}개` : ""}가 끝났어요. 결과를 정리하는 중…`;
  }
  if (last?.internal && /^\[맡긴 알림\]/.test(last.text))
    return "새 알림을 읽고 할 일을 정리하는 중…";
  return "생각하는 중…";
}
