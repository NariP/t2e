import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { showInCodeView } from "@/lib/code-view";
import { errorMessage } from "@/lib/error-text";
import { type GitOperation, gitOp, shortSha } from "@/lib/session-git";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { z } from "zod";
import { Button } from "../ui/button";
import { MenuButton } from "../ui/rows";
import { StatusBadge } from "../ui/status-badge";
import { useWorkbench } from "../workbench";
import "./git.css";
const count = z.number().nullish();
export const gitCardSchema = z.looseObject({
  op: z.string().max(20),
  result: z.string().max(20),
  before: z.string().max(64).optional(),
  head: z.string().max(64).optional(),
  to: z.string().max(64).optional(),
  was: z
    .looseObject({ ahead: count, behind: count, head: z.string().max(64).nullish() })
    .optional(),
  state: z.looseObject({
    branch: z.string().max(300),
    base: z.string().max(300),
    ahead: count,
    behind: count,
    head: z.string().max(64).nullish(),
    undo: z.string().max(64).nullish(),
    inProgress: z.string().max(20).nullish(),
    conflicts: z.array(z.string().max(1000)).max(500).nullish(),
  }),
});
type Card = z.infer<typeof gitCardSchema>;
function describe(c: Card): {
  title: string;
  line: string;
  tone: "success" | "warning" | "error" | "neutral";
  badge: string;
} {
  const s = c.state;
  const moved = `${shortSha(c.was?.head)} → ${shortSha(s.head)}`;
  if (c.result === "conflict")
    return {
      title: `${c.op === "pull" ? "pull" : "rebase"} · conflict ${s.conflicts?.length || 0}개로 멈춤`,
      line: "아래 파일을 resolve하고 git add 한 뒤 continue 하세요. abort 하면 시작 전으로 돌아가요.",
      tone: "error",
      badge: "conflict",
    };
  if (c.result === "up-to-date")
    return {
      title: `rebase onto ${s.base}`,
      line: "이미 최신이라 바꾼 게 없어요.",
      tone: "neutral",
      badge: "up to date",
    };
  if (c.op === "rebase" || c.op === "continue")
    return {
      title: `rebase onto ${s.base}`,
      line: `commit ${s.ahead ?? 0}개를 ${s.base}${c.was?.behind ? `(새 commit ${c.was.behind}개)` : ""} 위로 옮겼어요. commit 안 한 변경은 그대로예요(autostash).`,
      tone: "success",
      badge: "done",
    };
  if (c.op === "pull")
    return {
      title: `pull · ${s.branch}`,
      line: c.was?.head === s.head ? "이미 최신이에요." : `받아 왔어요. ${moved}`,
      tone: "success",
      badge: "done",
    };
  if (c.op === "amend")
    return {
      title: "amend",
      line: `마지막 commit을 고쳤어요. ${shortSha(c.before)} → ${shortSha(c.head || s.head)}`,
      tone: "success",
      badge: "done",
    };
  if (c.op === "push")
    return {
      title: `push --force-with-lease · ${s.branch}`,
      line: "origin의 브랜치를 지금 commit으로 바꿨어요.",
      tone: "success",
      badge: "done",
    };
  if (c.op === "reset")
    return {
      title: "reset",
      line: `직전 작업 전으로 돌렸어요. ${shortSha(c.to)}`,
      tone: "neutral",
      badge: "done",
    };
  if (c.op === "abort")
    return {
      title: "rebase --abort",
      line: "시작 전으로 돌아갔어요.",
      tone: "neutral",
      badge: "aborted",
    };
  return { title: c.op, line: c.result, tone: "neutral", badge: c.result };
}
export function ChatGit({
  card,
  sessionId,
  canExecute,
}: { card: Card; sessionId: string; canExecute: boolean }) {
  const { open } = useWorkbench();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [used, setUsed] = useState("");
  const d = describe(card);
  const conflict = card.result === "conflict";
  const rewritten = ["rebase", "continue", "amend"].includes(card.op) && card.result === "done";
  async function run(name: string, work: () => Promise<unknown>) {
    if (busy || !canExecute) return;
    setBusy(name);
    setError("");
    await attempt(
      async () => {
        const result = await work();
        if (
          result &&
          typeof result === "object" &&
          "result" in result &&
          result.result === "conflict"
        ) {
          setError(`conflict · ${describe({ ...card, result: "conflict" }).line}`);
          return;
        }
        setUsed(name);
      },
      (e) => {
        setError(errorMessage(e, "Git 작업을 마치지 못했어요."));
      },
      () => {
        setBusy("");
      },
    );
  }
  const op = (operation: GitOperation) => run(operation, () => gitOp(sessionId, operation));
  const view = (path?: string) => {
    showInCodeView({ sessionId, path, tab: path ? "changes" : undefined });
    open("changes");
  };
  const resolve = () =>
    run("resolve", () =>
      call("submit_followup", {
        sessionId,
        clientMessageId: crypto.randomUUID(),
        attachments: [],
        immediate: false,
        prompt: `rebase가 conflict로 멈췄어요. 아래 파일의 conflict를 resolve하고 git add 한 뒤 git 도구로 continue 해 주세요. 양쪽 의도를 모두 살리고, 판단이 필요한 곳은 알려 주세요.\n${(card.state.conflicts || []).map((f) => `- ${f}`).join("\n")}`,
      }),
    );
  const live = canExecute && !!sessionId && !used;
  return (
    <div className="chat-block git-card" data-tone={d.tone}>
      <p className="git-card-title">
        <strong>{d.title}</strong>
        <StatusBadge tone={d.tone}>{d.badge}</StatusBadge>
      </p>
      <p className="git-card-line">{d.line}</p>
      {conflict && (
        <ul className="git-card-files">
          {(card.state.conflicts || []).map((f) => (
            <li key={f}>
              <MenuButton type="button" onClick={() => view(f)} title="코드에서 보기">
                <code>{f}</code>
              </MenuButton>
            </li>
          ))}
        </ul>
      )}
      {live && (
        <div className="git-card-actions">
          {conflict && (
            <>
              <Button size="sm" disabled={!!busy} onClick={resolve}>
                봇이 resolve
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void op("continue")}
              >
                continue
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void op("abort")}>
                abort
              </Button>
            </>
          )}
          {rewritten && (
            <>
              <Button size="sm" disabled={!!busy} onClick={() => void op("push")}>
                push --force-with-lease
              </Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => view()}>
                코드에서 보기
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void op("reset")}>
                reset
              </Button>
            </>
          )}
          {card.op === "pull" && card.result === "done" && (
            <Button size="sm" variant="outline" onClick={() => view()}>
              코드에서 보기
            </Button>
          )}
        </div>
      )}
      {rewritten && live && (
        <small>
          rebase·amend 뒤에는 일반 push가 거절돼요. 그 사이 다른 사람이 push했으면 이 push도
          거절돼요.
        </small>
      )}
      {used && (
        <output data-inline="small">
          {used === "resolve" ? "봇에게 맡겼어요." : `${used} 했어요. 결과는 아래 카드에 있어요.`}
        </output>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
