import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { type Completed, PullStack } from "./PullStack";
import type { Language } from "./language";
const failed = { ko: "Git 작업을 마치지 못했어요.", en: "The Git action did not finish." };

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
const gitLabels: Record<Language, { conflict: string; push: string; base: string }> = {
  ko: {
    conflict: "충돌이 발생했어요. 파일을 해결하고 계속하거나 작업을 취소하세요.",
    push: "현재 원격 커밋이 다음 값이면 교체",
    base: "이전 기준 커밋",
  },
  en: {
    conflict: "Resolve conflicting files and continue, or abort the rebase.",
    push: "Replace remote head only if it still equals",
    base: "Prior base commit",
  },
};
function receiptText(language: Language, operation: Operation, conflict: boolean) {
  if (conflict) return gitLabels[language].conflict;
  return language === "ko" ? `${names[operation]} 완료` : `Completed ${operation}`;
}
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
        if (mounted) setError(errorMessage(e, failed));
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
        setError(errorMessage(e, failed));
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
      setReceipt(receiptText(language, r.operation, r.conflict));
      update(await invokeGit(thread, { kind: "overview" }));
    });
  }
  const opts = state?.rebasing
    ? (["continue", "abort"] as const)
    : (["rebase", "amend", "reset", "pull", "push"] as const);
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardContent className="flex flex-col items-start gap-3 px-5">
        {state && (
          <>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {state.branch || (ko ? "분리된 HEAD" : "Detached HEAD")}
            </p>
            {!state.rebasing && (
              <>
                <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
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
                <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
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
          <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
            <legend className="px-1 text-[13px] font-medium">
              {ko ? "Git 작업 확인" : "Review Git action"}
            </legend>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {card.subject.repository}
            </p>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {card.subject.branch} · {card.subject.head}
            </p>
            {card.subject.remote && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {card.subject.remote}
              </p>
            )}
            {card.subject.targetCommit && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {card.subject.target} · {card.subject.targetCommit}
              </p>
            )}
            {card.subject.upstream && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {gitLabels[language][card.subject.operation === "push" ? "push" : "base"]} ·{" "}
                {card.subject.upstream}
              </p>
            )}
            {card.subject.message && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {card.subject.message}
              </p>
            )}
            <Button disabled={busy} onClick={() => void apply()}>
              {ko ? `${names[card.subject.operation]} 적용` : `Apply ${card.subject.operation}`}
            </Button>
            <Button variant="ghost" onClick={() => setCard(null)}>
              {ko ? "Git 작업 취소" : "Cancel Git action"}
            </Button>
          </fieldset>
        )}
        {receipt && <output className="text-[13px] text-muted-foreground">{receipt}</output>}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
