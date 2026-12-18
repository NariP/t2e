import { BotTasksPopover } from "@/components/bot-tasks-popover";
import { ComposerStrip, type StripItem } from "@/components/composer-strip";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { useWorkbench } from "@/components/workbench";
import { attempt } from "@/lib/attempt";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { signals } from "@/lib/signals";
import { useNow } from "@/lib/use-now";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ImageIcon } from "lucide-react";
import { useEffect, useState } from "react";
import "./progress.css";

type Job = {
  id: string;
  thread: string;
  organization: string;
  state: string;
  created: number;
  prompt: string;
  title: string;
  engine: string;
  model: string;
  saved: boolean;
};
const labels = ["대기", "만드는 중", "확인 필요", "실패"];
function phase(job: Job) {
  if (job.state === "queued") return 0;
  if (job.state === "failed") return 3;
  if (job.state === "uncertain" || job.state === "blocked") return 2;
  return 1;
}
function parts(rows: Job[]) {
  return labels.map((label, i) => ({
    label,
    count: rows.filter((row) => phase(row) === i).length,
  }));
}
function summary(rows: Job[]) {
  return parts(rows)
    .filter((v) => v.count)
    .map((v) => `${v.label} ${v.count}`)
    .join(", ");
}

export function useProgress(organizations: string[], thread?: string) {
  const [revision, bump] = useState(0);
  const [result, set] = useState<{ key: string; rows: Job[]; error?: string }>();
  const key = JSON.stringify(organizations);
  const scope = JSON.stringify([key, thread]);
  const reload = () => bump((n) => n + 1);
  useHostEvent(["t2e:jobs", "t2e:workspace-changed"], reload);
  signals.workspaceChange.useOn(reload);
  signals.generationChange.useOn(reload);
  useEffect(() => {
    if (!nativeWorkspace) return;
    let live = true;
    const ids: string[] = JSON.parse(key);
    const timer = setTimeout(
      () => {
        void Promise.all(
          ids.map((organization) =>
            call<Job[]>("creative_action", { request: { op: "status", organization, thread } }),
          ),
        )
          .then((lists) => {
            if (live) set({ key: scope, rows: lists.flat().sort((a, b) => b.created - a.created) });
          })
          .catch((e) => {
            if (live)
              set({
                key: scope,
                rows: [],
                error: errorMessage(e, "생성 현황을 불러오지 못했어요."),
              });
          });
      },
      revision ? 40 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, scope, thread, revision]);
  if (result?.key !== scope) return { rows: [], revision, error: undefined };
  return { ...result, revision };
}

function elapsed(now: number, created: number) {
  const minutes = Math.max(0, Math.floor((now - created * 1000) / 60000));
  if (!minutes) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / 1440)}일 전`;
}
export function Progress({
  rows,
  writable = true,
  close,
}: { rows: Job[]; writable?: boolean; close?: () => void }) {
  const [busy, lock] = useState("");
  const [error, fail] = useState("");
  const now = useNow(30000, rows.length > 0);
  async function change(job: Job, op: "cancel" | "retry" | "acknowledge") {
    lock(job.id);
    fail("");
    await attempt(
      () =>
        call("creative_action", {
          request: { op, id: job.id, organization: job.organization },
        }),
      (e) => fail(errorMessage(e, "작업 상태를 변경하지 못했어요.")),
    );
    lock("");
  }
  if (!rows.length) return null;
  return (
    <section className="generation-progress" aria-label="진행 현황">
      <strong>{summary(rows)}</strong>
      <ErrorLine>{error}</ErrorLine>
      {rows.map((job) => (
        <article key={job.id}>
          <Button
            variant="ghost"
            className="generation-link"
            onClick={() => {
              close?.();
              openCaptureSource({ sessionId: job.thread, messageId: "" });
            }}
          >
            <ImageIcon size={20} aria-hidden />
            <span>
              <span className="block truncate">
                {labels[phase(job)]} · {job.prompt}
              </span>
              <small className="block truncate">
                {job.engine} · {job.model} · {job.title} · {elapsed(now, job.created)}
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
                  보내기 전 취소
                </Button>
              )}
              {job.state === "blocked" && job.saved && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void change(job, "retry")}
                >
                  결과 다시 확인
                </Button>
              )}
              {phase(job) >= 2 && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => void change(job, "acknowledge")}
                >
                  확인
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
  sessionId,
  org,
  bot,
  writable = true,
  onFull,
}: { sessionId: string; org: string; bot: boolean; writable?: boolean; onFull?: () => void }) {
  const { open } = useWorkbench();
  const { rows } = useProgress([org], sessionId);
  const production: StripItem | undefined = rows.length
    ? {
        name: "제작",
        counts: parts(rows),
        triggerLabel: `제작, ${summary(rows)}`,
        badge: {
          count: rows.length,
          warning: rows.some((row) => phase(row) >= 2),
        },
        panelLabel: "제작 현황",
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
              전체 보기
            </Button>
          </>
        ),
      }
    : undefined;
  if (bot) return <BotTasksPopover sessionId={sessionId} production={production} />;
  return <ComposerStrip className="bot-tasks-bar" items={production ? [production] : []} />;
}
