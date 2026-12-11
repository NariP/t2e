import { attempt } from "@/lib/attempt";
import {
  type BotRow,
  botTasks,
  duration,
  refreshBots,
  relativeTime,
  taskStatusLabel,
} from "@/lib/bots";
import { contextUsage } from "@/lib/context-usage";
import { errorMessage } from "@/lib/error-text";
import { modelLabel, taskModel, tierLabel } from "@/lib/model-tiers";
import { useSessionGit } from "@/lib/session-git";
import { call, nativeWorkspace } from "@/lib/workspace";
import type { Project, Session } from "@/lib/workspace";
import { useMemo, useState } from "react";
import { ApprovalCard } from "./approval-card";
import { SessionGitLine } from "./session-git-line";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./bots.css";
const tone = (s: string): StatusTone =>
  s === "running" || s === "queued" || s === "sleeping"
    ? "info"
    : s === "waiting"
      ? "warning"
      : s === "failed"
        ? "error"
        : s === "completed"
          ? "success"
          : "neutral";
export function BotTaskBoard({
  bot,
  sessions,
  projects,
  limit = 20,
  onOpen,
  only,
  empty = "아직 task가 없어요.",
}: {
  bot: BotRow;
  sessions: Session[];
  projects: Project[];
  limit?: number;
  onOpen: (s: Session) => void;
  only?: string[];
  empty?: string;
}) {
  const [showDone, setShowDone] = useState(false);
  const onlyKey = only?.join(",");
  const onlyIds = useMemo(
    () => (onlyKey === undefined ? undefined : onlyKey.split(",")),
    [onlyKey],
  );
  const { tasks, done } = useMemo(() => {
    const all = botTasks(bot, sessions, projects, 200);
    if (onlyIds) return { tasks: all.filter((t) => onlyIds.includes(t.session.id)), done: 0 };
    const live = all.filter((t) => !t.session.archived);
    const open = live.filter((t) => t.session.status !== "completed");
    return { tasks: (showDone ? live : open).slice(0, limit), done: live.length - open.length };
  }, [bot, sessions, projects, limit, onlyIds, showDone]);
  const [error, setError] = useState("");
  const doneToggle = done > 0 && (
    <Button
      variant="ghost"
      size="xs"
      type="button"
      aria-expanded={showDone}
      onClick={() => setShowDone((v) => !v)}
    >
      {showDone ? "완료된 일 숨기기" : `완료된 일 ${done}개 보기`}
    </Button>
  );
  const git = useSessionGit(
    tasks.slice(0, 12).map((t) => t.session.id),
    tasks.map((t) => t.session.status + t.session.updatedAt).join("|"),
  );
  if (!tasks.length)
    return (
      <>
        <p className="bot-board-empty">{done ? "지금 진행 중이거나 확인할 일이 없어요." : empty}</p>
        {doneToggle}
      </>
    );
  const running = tasks.filter(
    (t) => t.session.status === "running" || t.session.status === "queued",
  ).length;
  return (
    <>
      {running > 1 && <output className="bot-board-running">진행 중 {running}개</output>}
      <ul className="bot-board" aria-label={`${bot.name} 작업 보드`}>
        {tasks.map(({ session: s, project, elapsed }) => (
          <li key={s.id}>
            <Item type="button" onClick={() => onOpen(s)}>
              <span className="bot-board-head">
                <span
                  className="bot-board-project"
                  title={project ? `${project.name} · ${project.path}` : undefined}
                >
                  {project?.org || "프로젝트"}
                </span>
                <strong>{s.title}</strong>
              </span>
              <SessionGitLine git={git[s.id]} link={false} />
              <span className="bot-board-meta">
                <StatusBadge tone={tone(s.status)}>
                  {s.archived ? "보관됨" : taskStatusLabel[s.status] || s.status}
                </StatusBadge>
                <TaskModelChip session={s} />
                <TaskContext session={s} />
                <span>{duration(elapsed)}</span>
                <span>{relativeTime(s.updatedAt)}</span>
              </span>
              {(s.approvals?.[0]?.title || s.activities?.at(-1)?.text || s.error) && (
                <span className="bot-board-line">
                  {s.approvals?.[0]?.title ||
                    (s.status === "failed" && s.error
                      ? errorMessage(s.error, "맡긴 일을 마치지 못했어요.")
                      : s.activities.at(-1)?.text)}
                </span>
              )}
            </Item>
            {nativeWorkspace &&
              !s.archived &&
              s.approvals?.map((a) => (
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
                        setError(errorMessage(e, "맡긴 일을 바꾸지 못했어요."));
                      },
                    );
                  }}
                />
              ))}
          </li>
        ))}
      </ul>
      {doneToggle}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </>
  );
}

export function TaskModelChip({ session }: { session: Session }) {
  const m = taskModel(session);
  if (!m.tier && !m.model) return null;
  const text = [
    tierLabel(m.tier),
    m.model ? `${modelLabel(m.model)}${m.effort ? ` · ${m.effort}` : ""}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      className="bot-task-model"
      title={
        m.substituted && m.wanted ? `${modelLabel(m.wanted)}를 쓸 수 없어 대신 돌았어요` : undefined
      }
    >
      {text}
      {m.substituted && m.wanted ? ` (${modelLabel(m.wanted)} 대신)` : ""}
    </span>
  );
}

function TaskContext({ session }: { session: Session }) {
  const u = contextUsage(session.usage);
  const percent = u.percent;
  if (percent === null || percent < 40) return null;
  return (
    <span
      className={`bot-task-context ${percent >= 80 ? "is-heavy" : ""}`}
      title="이 작업이 매 요청마다 다시 읽는 대화 분량이에요. 절반을 넘으면 실행기가 압축해요."
    >
      맥락 {percent}%
    </span>
  );
}
