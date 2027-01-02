import { type Text, useText } from "@/features/organizations/language";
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
import { OrganizationName } from "@/lib/orgs";
import { providerName } from "@/lib/providers";
import { useSessionGit } from "@/lib/session-git";
import { interruptedLabel, isInterrupted } from "@/lib/session-status";
import { featureWaiting } from "@/lib/task-list";
import { call, nativeWorkspace } from "@/lib/workspace";
import type { Project, Session } from "@/lib/workspace";
import { Fragment } from "react";
import { useMemo, useState } from "react";
import { ApprovalCard } from "./approval-card";
import { HandBackButton } from "./hand-back-button";
import { SessionGitLine } from "./session-git-line";
import { PlanHeader, WaitingSteps, boardSections, branchHint } from "./task-plan-header";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./bots.css";

export type WorktreeBuildLockState = "none" | "holding" | "waiting";
export type WorktreeBuildLockInfo = {
  state: WorktreeBuildLockState;
  label?: string;
  holder?: string;
};
export type SessionRuntimeMeta = Session & {
  subagentCount?: number;
  activeSubagents?: number;
  worktreeBuildLock?: WorktreeBuildLockState | WorktreeBuildLockInfo;
  buildLock?: WorktreeBuildLockState | WorktreeBuildLockInfo;
};

export function resolveSubagentCount(
  session: SessionRuntimeMeta,
  bot?: Pick<BotRow, "taskInfo">,
  allSessions?: Session[],
): number {
  const direct = session.subagentCount ?? session.activeSubagents;
  if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) {
    return Math.round(direct);
  }
  if (!bot?.taskInfo) return 0;
  const sessionMap = new Map((allSessions ?? []).map((s) => [s.id, s]));
  let count = 0;
  for (const [childId, info] of Object.entries(bot.taskInfo)) {
    if (info.parent !== session.id) continue;
    const child = sessionMap.get(childId);
    if (!child || ["running", "queued", "waiting"].includes(child.status)) {
      count += 1;
    }
  }
  return count;
}

export function resolveWorktreeBuildLock(session: SessionRuntimeMeta): WorktreeBuildLockInfo {
  const raw = session.worktreeBuildLock ?? session.buildLock;
  if (typeof raw === "string") {
    if (raw === "holding" || raw === "waiting") return { state: raw };
    return { state: "none" };
  }
  if (raw && typeof raw === "object") {
    if (raw.state === "holding" || raw.state === "waiting") {
      return { state: raw.state, label: raw.label, holder: raw.holder };
    }
    return { state: "none" };
  }
  for (let i = (session.activities?.length ?? 0) - 1; i >= 0; i -= 1) {
    const detail = session.activities[i]?.detail ?? "";
    if (detail === "t2e:build-lock:released") return { state: "none" };
    if (detail === "t2e:build-lock:holding") return { state: "holding" };
    if (detail === "t2e:build-lock:waiting") return { state: "waiting" };
  }
  return { state: "none" };
}

export function SubagentBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <StatusBadge tone="info">
      {"Subagent" as const} {count}
    </StatusBadge>
  );
}

export function WorktreeLockChip({ lock }: { lock: WorktreeBuildLockInfo }) {
  const t = useText();
  if (lock.state === "none") return null;
  return (
    <StatusBadge tone={lock.state === "holding" ? "review" : "warning"}>
      {lock.label ||
        (lock.state === "holding"
          ? t("Worktree Build Lock held", "Worktree Build Lock 보유")
          : t("Worktree Build Lock waiting", "Worktree Build Lock 대기"))}
    </StatusBadge>
  );
}

const taskTones: Record<string, StatusTone> = {
  running: "info",
  queued: "info",
  sleeping: "info",
  waiting: "warning",
  failed: "error",
  completed: "success",
};

function tone(status: string): StatusTone {
  const result = taskTones[status];
  return typeof result === "string" ? result : "neutral";
}

function doneCount(t: Text, count: number) {
  return count === 1
    ? t("Show 1 finished item", "완료된 일 1개 보기")
    : t("Show {count} finished items", "완료된 일 {count}개 보기", { count });
}

function statusView(t: Text, session: Session): { tone: StatusTone; label: string } {
  if (session.archived) return { tone: tone(session.status), label: t("Archived", "보관됨") };
  if (isInterrupted(session)) return { tone: "warning", label: interruptedLabel(t) };
  return {
    tone: tone(session.status),
    label: taskStatusLabel(t, session.status) || session.status,
  };
}

export function BotTaskBoard({
  bot,
  sessions,
  projects,
  limit = 20,
  onOpen,
  only,
  empty,
}: {
  bot: BotRow;
  sessions: Session[];
  projects: Project[];
  limit?: number;
  onOpen: (s: Session) => void;
  only?: string[];
  empty?: string;
}) {
  const t = useText();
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
  const { waitingGroups, groups, rows, pending } = useMemo(
    () => boardSections(bot, sessions, t, tasks, onlyIds),
    [bot, sessions, t, tasks, onlyIds],
  );
  const doneToggle = done > 0 && (
    <Button
      variant="ghost"
      size="xs"
      type="button"
      aria-expanded={showDone}
      onClick={() => setShowDone((v) => !v)}
    >
      {showDone ? t("Hide finished work", "완료된 일 숨기기") : doneCount(t, done)}
    </Button>
  );
  const git = useSessionGit(
    tasks.slice(0, 12).map((t) => t.session.id),
    tasks.map((t) => t.session.status + t.session.updatedAt).join("|"),
  );
  if (!tasks.length && !waitingGroups.length)
    return (
      <>
        <p className="bot-board-empty">
          {done
            ? t(
                "Nothing in progress or to review right now.",
                "지금 진행 중이거나 확인할 일이 없어요.",
              )
            : (empty ?? t("No tasks yet.", "아직 task가 없어요."))}
        </p>
        {doneToggle}
      </>
    );
  const running = tasks.filter(
    (t) => t.session.status === "running" || t.session.status === "queued",
  ).length;
  return (
    <>
      {running > 1 && (
        <output className="bot-board-running">
          {t("{count} in progress", "진행 중 {count}개", { count: running })}
        </output>
      )}
      <ul
        className="bot-board"
        aria-label={t("{name} task board", "{name} 작업 보드", { name: bot.name })}
      >
        {waitingGroups.map((group) => (
          <WaitingSteps key={group[0].id} rows={group} header />
        ))}
        {groups.map((group) => {
          const row = rows.get(group[0].session.id);
          return (
            <Fragment key={group[0].session.id}>
              {row?.planId && (
                <li>
                  <PlanHeader row={row} />
                </li>
              )}
              {group.map(({ session: s, info, project, elapsed }) => {
                const runtime = s as SessionRuntimeMeta;
                const subagents = resolveSubagentCount(runtime, bot, sessions);
                const buildLock = resolveWorktreeBuildLock(runtime);
                const approvalTitle = featureWaiting(s, t) || s.approvals?.[0]?.title;
                const lastActivity = s.activities?.at(-1)?.text;
                const hasDetail = approvalTitle || lastActivity || s.error;
                const status = statusView(t, s);
                const canHandBack = isInterrupted(s) && !s.archived && !info?.parent;
                const canShowApprovals = nativeWorkspace && !s.archived;
                return (
                  <li key={s.id}>
                    <Item type="button" onClick={() => onOpen(s)}>
                      <span className="bot-board-head">
                        <span
                          className="bot-board-project"
                          title={project ? `${project.name} · ${project.path}` : undefined}
                        >
                          {project?.org ? (
                            <OrganizationName id={project.org} />
                          ) : (
                            t("Project", "프로젝트")
                          )}
                        </span>
                        <strong>{s.title}</strong>
                      </span>
                      <SessionGitLine
                        git={git[s.id] === undefined ? branchHint(s.featureBranch) : git[s.id]}
                        link={false}
                      />
                      <span className="bot-board-meta">
                        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                        <SubagentBadge count={subagents} />
                        <WorktreeLockChip lock={buildLock} />
                        <TaskModelChip session={s} />
                        <TaskContext session={s} />
                        <span>{duration(t, elapsed)}</span>
                        <span>{relativeTime(t, s.updatedAt)}</span>
                      </span>
                      {hasDetail && (
                        <span className="bot-board-line">
                          {approvalTitle ||
                            (s.status === "failed" && s.error
                              ? errorMessage(s.error, {
                                  en: "Could not finish the assigned task.",
                                  ko: "맡긴 일을 마치지 못했어요.",
                                })
                              : lastActivity)}
                        </span>
                      )}
                    </Item>
                    {canHandBack && (
                      <HandBackButton
                        botId={bot.id}
                        sessionId={s.id}
                        projectId={s.projectId}
                        title={s.title}
                      />
                    )}
                    {canShowApprovals &&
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
                                setError(
                                  errorMessage(e, {
                                    en: "Could not change the assigned task.",
                                    ko: "맡긴 일을 바꾸지 못했어요.",
                                  }),
                                );
                              },
                            );
                          }}
                        />
                      ))}
                  </li>
                );
              })}
              {row?.planId && <WaitingSteps rows={pending.get(row.planId) ?? []} />}
            </Fragment>
          );
        })}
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

export function TaskModelChip({
  session,
  stage = "",
  modelOnly = false,
}: { session: Session; stage?: string; modelOnly?: boolean }) {
  const t = useText();
  const m = taskModel(session);
  const effort = !modelOnly && m.effort ? ` · ${m.effort}` : "";
  const fallbackModel = modelOnly ? "" : providerName(session.provider, true);
  const ran = m.model ? modelLabel(m.model, t) : fallbackModel;
  const text = modelOnly
    ? `${ran}${effort}`
    : [stage || tierLabel(t, m.tier), `${ran}${effort}`].filter(Boolean).join(" · ");
  if (!text) return null;
  return (
    <span
      className="bot-task-model"
      title={
        m.substituted && m.wanted
          ? t(
              "{model} wasn't available, so this ran instead",
              "{model}를 쓸 수 없어 대신 돌았어요",
              {
                model: modelLabel(m.wanted, t),
              },
            )
          : undefined
      }
    >
      {text}
      {m.substituted && m.wanted
        ? t(" (instead of {model})", " ({model} 대신)", { model: modelLabel(m.wanted, t) })
        : ""}
    </span>
  );
}

function TaskContext({ session }: { session: Session }) {
  const t = useText();
  const u = contextUsage(session.usage);
  const percent = u.percent;
  if (percent === null || percent < 40) return null;
  return (
    <span
      className={`bot-task-context ${percent >= 80 ? "is-heavy" : ""}`}
      title={t(
        "How much chat this task rereads on every request. Past half, the runner compacts it.",
        "이 작업이 매 요청마다 다시 읽는 대화 분량이에요. 절반을 넘으면 실행기가 압축해요.",
      )}
    >
      {t("Context {percent}%", "맥락 {percent}%", { percent })}
    </span>
  );
}
