import { attempt } from "@/lib/attempt";
import { type BotRow, refreshBots, sessionIndex, useBotView } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import type { Plan } from "@/lib/plan-view";
import { taskRows } from "@/lib/task-list";
import { showTaskPanel } from "@/lib/task-panel";
import { call, nativeWorkspace } from "@/lib/workspace";
import { Fragment, useMemo, useState } from "react";
import { ApprovalCard } from "../approval-card";
import { BotAvatar, normalizeAvatar } from "../bot-avatar";
import { TaskLine } from "../bot-flows-live";
import { Button } from "../ui/button";
import { useWorkbench } from "../workbench";
const summary = (warn: number, busy: number) =>
  [warn ? `확인 필요 ${warn}` : "", busy ? `진행·대기 ${busy}` : ""].filter(Boolean).join(" · ") ||
  "열린 task 없음";
export function ChatBotTasks({ id }: { id: string }) {
  const data = useBotView(id);
  const workbench = useWorkbench();
  const bot = data.bot;
  const { open, done } = useMemo(
    () =>
      bot ? taskRows(bot as BotRow & { plans?: Plan[] }, data.sessions) : { open: [], done: [] },
    [bot, data.sessions],
  );
  const [picked, setPicked] = useState("");
  const [error, setError] = useState("");
  if (!bot)
    return (
      <div className="chat-block">
        <output>{data.loaded ? "이 봇의 작업을 볼 수 없어요." : "작업 보드를 불러오는 중…"}</output>
      </div>
    );
  const warn = open.filter((r) => r.state === "warn");
  const busy = open.filter((r) => r.state !== "warn");
  const rows = [...warn.map((r) => ({ ...r, depth: 0 })), ...busy];
  const shown = rows.slice(0, LIMIT);
  const all = [...open, ...done];
  const sessions = sessionIndex(data.sessions);
  const more = () => {
    showTaskPanel({ botId: bot.id });
    workbench.open("tasks");
  };
  return (
    <section className="chat-block bot-tasks-block bot-tasklist" aria-label={`${bot.name} task`}>
      <div className="bot-tasklist-head">
        <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="idle" size={22} />
        <strong>{bot.name} · task</strong>
        <span>{summary(warn.length, busy.length)}</span>
        <span className="bot-tasklist-space" />
        <Button size="sm" variant="ghost" onClick={more}>
          크게 보기
        </Button>
      </div>
      {shown.map((r) => {
        const s = r.sessionId ? sessions.get(r.sessionId) : undefined;
        return (
          <Fragment key={r.id}>
            <TaskLine
              row={r}
              all={all}
              sessions={data.sessions}
              open={picked === r.id}
              onToggle={() => setPicked((p) => (p === r.id ? "" : r.id))}
            />
            {nativeWorkspace &&
              s &&
              !s.archived &&
              s.approvals?.map((a) => (
                <div key={a.id} className="bot-tasks-approval">
                  <ApprovalCard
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
                </div>
              ))}
          </Fragment>
        );
      })}
      {(rows.length > LIMIT || done.length > 0) && (
        <Button variant="ghost" size="xs" type="button" onClick={more}>
          {[
            rows.length > LIMIT && `나머지 ${rows.length - LIMIT}개`,
            done.length && `완료 ${done.length}개`,
          ]
            .filter(Boolean)
            .join(" · ")}
          는 크게 보기에서
        </Button>
      )}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </section>
  );
}
const LIMIT = 8;
