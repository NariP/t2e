import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { type Completed, PullStack } from "./PullStack";
import type { Language } from "./language";

export type GitState = {
  head: string;
  organization: string;
  project: string;
  branch: string;
  branches: string[];
  remote: string | null;
  rebasing: boolean;
};
type Operation = "rebase" | "amend" | "reset" | "continue" | "abort" | "push" | "pull" | "restack";
type Preview = {
  token: string;
  subject: {
    operation: Operation;
    repository: string;
    branch: string;
    head: string;
    remote: string | null;
    target: string;
    targetCommit: string;
    message: string;
    upstream: string;
  };
};
const names = {
  rebase: "리베이스",
  amend: "커밋 수정",
  reset: "복구 지점으로 재설정",
  continue: "리베이스 계속",
  abort: "리베이스 취소",
  push: "푸시",
  pull: "풀",
  restack: "스택 재정렬",
};
function invokeGit<T>(thread: string, action: Record<string, unknown>) {
  return invoke<T>("project_git_action", { thread, action });
}

export function GitCards({ thread, language }: { thread: string; language: Language }) {
  const ko = language === "ko";
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {ko ? "Git 작업" : "Git actions"}
      </Button>
      {open && <Operations key={thread} thread={thread} language={language} />}
    </>
  );
}
function Operations({ thread, language }: { thread: string; language: Language }) {
  const ko = language === "ko";
  const [state, update] = useState<GitState | null>(null);
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const [card, setCard] = useState<Preview | null>(null);
  const [done, setDone] = useState<Completed | null>(null);
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    let mounted = true;
    invokeGit<GitState>(thread, { kind: "overview" })
      .then((s) => {
        if (mounted) update(s);
      })
      .catch((e) => {
        if (mounted) setError(String(e));
      });
    return () => {
      mounted = false;
    };
  }, [thread]);
  async function work(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setReceipt("");
    await attempt(
      async () => {
        await action();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        locked.current = false;
        setBusy(false);
      },
    );
  }
  async function preview(operation: Operation, base = target, upstream = "") {
    await work(async () => {
      setCard(null);
      setCard(
        await invokeGit(thread, {
          kind: "preview",
          operation,
          target: base,
          message: operation === "amend" ? message : "",
          upstream,
        }),
      );
    });
  }
  async function apply() {
    if (!card) return;
    await work(async () => {
      setCard(null);
      const r = await invokeGit<{ conflict: boolean; operation: Operation; head: string }>(thread, {
        kind: "apply",
        token: card.token,
      });
      setDone(r);
      setReceipt(
        r.conflict
          ? ko
            ? "충돌이 발생했어요. 파일을 해결하고 계속하거나 작업을 취소하세요."
            : "Resolve conflicting files and continue, or abort the rebase."
          : ko
            ? `${names[r.operation]} 완료`
            : `Completed ${r.operation}`,
      );
      update(await invokeGit(thread, { kind: "overview" }));
    });
  }
  const opts = state?.rebasing
    ? (["continue", "abort"] as const)
    : (["rebase", "amend", "reset", "pull", "push"] as const);
  return (
    <Card>
      <CardContent>
        {state && (
          <>
            <p>{state.branch || (ko ? "분리된 HEAD" : "Detached HEAD")}</p>
            {!state.rebasing && (
              <>
                <Label>
                  {ko ? "기준 브랜치" : "Base branch"}
                  <Select
                    label={ko ? "기준 브랜치" : "Base branch"}
                    value={target}
                    onValueChange={setTarget}
                    options={[
                      { value: "", label: ko ? "브랜치 선택" : "Choose branch" },
                      ...state.branches
                        .filter((b) => b !== state.branch)
                        .map((b) => ({ value: b, label: b })),
                    ]}
                  />
                </Label>
                <Label>
                  {ko ? "커밋 메시지" : "Commit message"}
                  <Input value={message} onChange={(e) => setMessage(e.target.value)} />
                </Label>
              </>
            )}
            {opts.map((op) => (
              <Button
                variant="outline"
                key={op}
                disabled={
                  busy ||
                  (op === "rebase" && !target) ||
                  ((op === "pull" || op === "push") && !state.remote)
                }
                onClick={() => void preview(op)}
              >
                {ko ? `${names[op]} 검토` : `Review ${op}`}
              </Button>
            ))}
          </>
        )}
        {state && <PullStack state={state} ko={ko} done={done} review={preview} />}
        {card && (
          <fieldset>
            <legend>{ko ? "Git 작업 확인" : "Review Git action"}</legend>
            <p>{card.subject.repository}</p>
            <p>
              {card.subject.branch} · {card.subject.head}
            </p>
            {card.subject.remote && <p>{card.subject.remote}</p>}
            {card.subject.targetCommit && (
              <p>
                {card.subject.target} · {card.subject.targetCommit}
              </p>
            )}
            {card.subject.upstream && (
              <p>
                {card.subject.operation === "push"
                  ? ko
                    ? "현재 원격 커밋이 다음 값이면 교체"
                    : "Replace remote head only if it still equals"
                  : ko
                    ? "이전 기준 커밋"
                    : "Prior base commit"}{" "}
                · {card.subject.upstream}
              </p>
            )}
            {card.subject.message && <p>{card.subject.message}</p>}
            <Button disabled={busy} onClick={() => void apply()}>
              {ko ? `${names[card.subject.operation]} 적용` : `Apply ${card.subject.operation}`}
            </Button>
            <Button variant="ghost" onClick={() => setCard(null)}>
              {ko ? "Git 작업 취소" : "Cancel Git action"}
            </Button>
          </fieldset>
        )}
        {receipt && <output>{receipt}</output>}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
