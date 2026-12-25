import { type Text, useText } from "@/features/organizations/language";
import { type BoardTeamStatus, p2, p2Available, requireP2 } from "@/lib/p2-commands";
import { interruptedLabel } from "@/lib/session-status";
import { useAction } from "@/lib/use-action";
import { GitBranch, RefreshCw, Users } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { StatusBadge } from "./ui/status-badge";

const STATE_TONE: Record<string, "success" | "info" | "warning" | "neutral"> = {
  done: "success",
  active: "info",
  running: "info",
  interrupted: "warning",
  failed: "warning",
  cancelled: "warning",
  stopped: "neutral",
};

function memberStateLabel(t: Text, state: string): string {
  return state === "interrupted" ? interruptedLabel(t) : state;
}

export function SwarmBoardTeam({
  thread,
  boardId,
  projectId,
}: {
  thread: string;
  boardId: string;
  projectId?: string;
}) {
  const t = useText();
  const [status, setStatus] = useState<BoardTeamStatus | null>(null);
  const { busy, error, run } = useAction<unknown>(null);

  const load = useEffectEvent(
    (targetThread: string, targetBoard: string, targetProject?: string) => {
      if (!p2Available()) return;
      void run(
        async () => {
          const next = requireP2(
            await p2.swarmBoardStatus({
              thread: targetThread,
              boardId: targetBoard,
              projectId: targetProject,
            }),
          );
          setStatus(next);
        },
        (cause) => cause,
      );
    },
  );

  useEffect(() => {
    load(thread, boardId, projectId);
  }, [thread, boardId, projectId]);

  return (
    <section
      className="swarm-card"
      aria-label={t("Team and integration branch", "팀 구성 및 통합 브랜치")}
    >
      <div className="swarm-row">
        <h3>
          <Users />
          {t("Team", "팀 구성")}
        </h3>
        <div className="swarm-row">
          {status && (
            <StatusBadge tone={STATE_TONE[status.state] ?? "neutral"}>{status.state}</StatusBadge>
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={busy}
            aria-label={t("Refresh team status", "팀 상태 새로고침")}
            onClick={() => load(thread, boardId, projectId)}
          >
            <RefreshCw />
          </Button>
        </div>
      </div>
      {status && (
        <>
          <div className="swarm-row">
            <small>
              <GitBranch /> {t("Integration branch", "통합 브랜치")}{" "}
              <code>{status.stagingBranch || `team/${boardId}`}</code>
            </small>
            <small>
              {t(
                "Outbound quota {used}/{max} · Max concurrent {concurrent} · Depth {depth}",
                "발신 쿼터 {used}/{max} · 최대 동시 {concurrent} · 깊이 {depth}",
                {
                  used: status.quotas.myOutbound,
                  max: status.quotas.maxOutbound,
                  concurrent: status.maxConcurrent,
                  depth: status.maxDepth,
                },
              )}
            </small>
          </div>
          {status.summary && <p>{status.summary}</p>}
          {status.members.length > 0 && (
            <ul className="swarm-list">
              {status.members.map((m) => (
                <li key={m.handle} className="swarm-task">
                  <div className="swarm-row">
                    <strong>@{m.handle}</strong>
                    <StatusBadge tone={STATE_TONE[m.state] ?? "neutral"}>
                      {m.role} · {memberStateLabel(t, m.state)}
                    </StatusBadge>
                  </div>
                  {m.worktreeBranch && (
                    <small>
                      {t("Branch", "브랜치")} <code>{m.worktreeBranch}</code> ·{" "}
                      {t("Depth {depth}", "깊이 {depth}", { depth: m.depth })}
                    </small>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ErrorLine
        error={error}
        failed={{
          en: "Could not load the team board status.",
          ko: "팀 보드 상태를 불러오지 못했어요.",
        }}
      />
    </section>
  );
}
