import { attempt } from "@/lib/attempt";
import { refreshBots, taskSessions, useBotViewOfChat, useSyncedProjects } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { ApprovalCard } from "./approval-card";
export function BotTaskApprovals({
  sessionId,
  canExecute,
}: { sessionId: string; canExecute: boolean }) {
  const data = useBotViewOfChat(sessionId);
  const bot = data.bot;
  const projects = useSyncedProjects();
  const [error, setError] = useState("");
  if (!bot) return null;
  const waiting = taskSessions(bot, data.sessions).filter(
    (s) => !s.archived && s.approvals?.length,
  );
  if (!waiting.length) return null;
  return (
    <div className="bot-task-approvals" aria-label="task가 기다리는 확인">
      {waiting.map((s) => (
        <section key={s.id}>
          <p className="bot-task-approvals-from">
            {projects.find((p) => p.id === s.projectId)?.name || "프로젝트"} · {s.title}
          </p>
          {s.approvals.map((a) =>
            canExecute ? (
              <ApprovalCard
                key={a.id}
                approval={a}
                onAnswer={async (allow, answers) => {
                  setError("");
                  await attempt(
                    async () => {
                      await call("answer_work", {
                        sessionId: s.id,
                        approvalId: a.id,
                        allow,
                        answers,
                      });
                      refreshBots();
                    },
                    (e) => {
                      setError(errorMessage(e, "승인 요청을 처리하지 못했어요."));
                    },
                  );
                }}
              />
            ) : (
              <p key={a.id} className="bot-board-empty">
                {a.title} — 이 기기에서는 확인할 수 없어요.
              </p>
            ),
          )}
        </section>
      ))}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </div>
  );
}
