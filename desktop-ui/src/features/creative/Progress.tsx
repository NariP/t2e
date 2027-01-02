import { BotTasksPopover } from "@/components/bot-tasks-popover";
import { ComposerStrip, type StripItem } from "@/components/composer-strip";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { useWorkbench } from "@/components/workbench";
import { attempt } from "@/lib/attempt";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import type { CreativeJob as Job } from "@/lib/ipc.generated";
import { signals } from "@/lib/signals";
import { useNow } from "@/lib/use-now";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ImageIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Text, useText } from "../organizations/language";
import "./progress.css";

const labels = (t: Text) => [
  t("Waiting", "대기"),
  t("Creating", "만드는 중"),
  t("Needs attention", "확인 필요"),
  t("Failed", "실패"),
];
function phase(job: Job) {
  if (job.state === "queued") return 0;
  if (job.state === "failed") return 3;
  if (job.state === "uncertain" || job.state === "blocked") return 2;
  return 1;
}
function parts(t: Text, rows: Job[]) {
  return labels(t).map((label, i) => ({
    label,
    count: rows.filter((row) => phase(row) === i).length,
  }));
}
function summary(t: Text, rows: Job[]) {
  return parts(t, rows)
    .filter((v) => v.count)
    .map((v) => `${v.label} ${v.count}`)
    .join(", ");
}

export function useProgress(organizations: string[], thread?: string) {
  const [result, set] = useState<{ key: string; rows: Job[]; revision: number; error?: string }>();
  const key = JSON.stringify(organizations);
  const scope = JSON.stringify([key, thread]);
  const schedule = useRef<(explicit: boolean) => void>(() => {});
  const background = () => schedule.current(false);
  const urgent = () => schedule.current(true);
  useHostEvent("t2e:jobs", urgent);
  useHostEvent("t2e:workspace-changed", background);
  signals.workspaceChange.useOn(background);
  signals.generationChange.useOn(urgent);
  useEffect(() => {
    if (!nativeWorkspace) return;
    const ids: string[] = JSON.parse(key);
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let pending = false;
    let requested = false;
    let last: string | undefined;
    function plan(explicit: boolean) {
      if (!live) return;
      if (timer !== undefined && requested) return;
      requested = requested || explicit;
      if (busy) {
        pending = true;
        return;
      }
      if (timer !== undefined) {
        if (!explicit) return;
        clearTimeout(timer);
      }
      timer = setTimeout(load, requested ? 40 : 250);
    }
    function load() {
      timer = undefined;
      busy = true;
      const force = requested;
      requested = false;
      function publish(rows: Job[], error?: string) {
        if (!live) return;
        const signature = JSON.stringify([rows, error]);
        if (!force && last === signature) return;
        last = signature;
        set((previous) => ({ key: scope, rows, error, revision: (previous?.revision ?? 0) + 1 }));
      }
      void Promise.all(
        ids.map((organization) =>
          call("creative_action", {
            request: { op: "status", org: organization, sessionId: thread },
          }),
        ),
      )
        .then((lists) => publish(lists.flat().sort((a, b) => b.created - a.created)))
        .catch((e) =>
          publish(
            [],
            errorMessage(e, {
              en: "Could not load creation status.",
              ko: "생성 현황을 불러오지 못했어요.",
            }),
          ),
        )
        .finally(() => {
          busy = false;
          if (live && pending) {
            pending = false;
            plan(requested);
          }
        });
    }
    schedule.current = plan;
    timer = setTimeout(load, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, scope, thread]);
  if (result?.key !== scope) return { rows: [], revision: result?.revision ?? 0, error: undefined };
  return result;
}

function elapsed(t: Text, now: number, created: number) {
  const minutes = Math.max(0, Math.floor((now - created * 1000) / 60000));
  if (!minutes) return t("Just now", "방금");
  if (minutes < 60) return t("{count} min ago", "{count}분 전", { count: minutes });
  if (minutes < 1440)
    return t("{count} hr ago", "{count}시간 전", { count: Math.floor(minutes / 60) });
  const days = Math.floor(minutes / 1440);
  if (days === 1) return t("1 day ago", "1일 전");
  return t("{count} days ago", "{count}일 전", { count: days });
}
export function Progress({
  rows,
  writable = true,
  close,
}: { rows: Job[]; writable?: boolean; close?: () => void }) {
  const t = useText();
  const [busy, lock] = useState("");
  const [error, fail] = useState("");
  const now = useNow(30000, rows.length > 0);
  async function change(job: Job, op: "cancel" | "retry" | "acknowledge") {
    lock(job.id);
    fail("");
    await attempt(
      () =>
        call("creative_action", {
          request: { op, id: job.id, org: job.org },
        }),
      (e) =>
        fail(
          errorMessage(e, {
            en: "Could not change the task state.",
            ko: "작업 상태를 변경하지 못했어요.",
          }),
        ),
    );
    lock("");
  }
  if (!rows.length) return null;
  return (
    <section className="generation-progress" aria-label={t("Progress", "진행 현황")}>
      <strong>{summary(t, rows)}</strong>
      <ErrorLine>{error}</ErrorLine>
      {rows.map((job) => (
        <article key={job.id}>
          <Button
            variant="ghost"
            className="generation-link"
            onClick={() => {
              close?.();
              openCaptureSource({ sessionId: job.sessionId, messageId: "" });
            }}
          >
            <ImageIcon size={20} aria-hidden />
            <span>
              <span className="block truncate">
                {labels(t)[phase(job)]} · {job.prompt}
              </span>
              <small className="block truncate">
                {job.engine} · {job.model} · {job.title} · {elapsed(t, now, job.created)}
              </small>
            </span>
          </Button>
          {writable && (
            <div>
              {job.state === "queued" && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void change(job, "cancel")}
                >
                  {t("Cancel before sending", "보내기 전 취소")}
                </Button>
              )}
              {job.state === "blocked" && job.saved && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void change(job, "retry")}
                >
                  {t("Check result again", "결과 다시 확인")}
                </Button>
              )}
              {phase(job) >= 2 && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => void change(job, "acknowledge")}
                >
                  {t("OK", "확인")}
                </Button>
              )}
            </div>
          )}
        </article>
      ))}
    </section>
  );
}

export function ConversationStrip({
  projectId,
  sessionId,
  org,
  bot,
  writable = true,
  onFull,
}: {
  sessionId: string;
  org: string;
  projectId?: string;
  bot: boolean;
  writable?: boolean;
  onFull?: () => void;
}) {
  const t = useText();
  const { open } = useWorkbench();
  const { rows } = useProgress([org], sessionId);
  const production: StripItem | undefined = rows.length
    ? {
        name: t("Creation", "제작"),
        counts: parts(t, rows),
        triggerLabel: t("Creation, {summary}", "제작, {summary}", { summary: summary(t, rows) }),
        badge: {
          count: rows.length,
          warning: rows.some((row) => phase(row) >= 2),
        },
        panelLabel: t("Creation progress", "제작 현황"),
        panelClass: "production-drawer",
        content: (close) => (
          <>
            <Progress rows={rows} writable={writable} close={close} />
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                close();
                if (onFull) onFull();
                else open("create");
              }}
            >
              {t("View all", "전체 보기")}
            </Button>
          </>
        ),
      }
    : undefined;
  if (bot || projectId)
    return (
      <BotTasksPopover
        sessionId={sessionId}
        projectId={bot ? undefined : projectId}
        production={production}
      />
    );
  return <ComposerStrip className="bot-tasks-bar" items={production ? [production] : []} />;
}
