import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { textFor } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { type GitHubIdentity, connectCli, connectGitHub } from "./git-policy";
import { updateDirectory } from "./store";

type Progress = { id: string } & (
  | { state: "starting" | "cancelled" }
  | { state: "waiting_browser"; code: string; url: string }
  | { state: "open_failed" }
  | { state: "failed"; message: string }
  | ({ state: "succeeded" } & GitHubIdentity)
);

const cancel = (id: string) => invoke<void>("gh_login_cancel", { id });

export function GitHubLogin({
  org,
  language,
  busy,
  onBusy,
  repository,
  onConnected,
}: {
  repository?: string | null;
  onConnected?: () => Promise<void>;
  org: string;
  language: "en" | "ko";
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const t = textFor(language);
  const [accounts, setAccounts] = useState<string[] | null>(null);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    let live = true;
    void attempt(
      async () => {
        const names = await invoke<string[]>("gh_accounts");
        if (live) setAccounts(Array.isArray(names) ? names : []);
      },
      () => {
        if (live) setAccounts([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const session = useRef<{ id?: string; stop?: () => void } | null>(null);
  useEffect(
    () => () => {
      const login = session.current;
      session.current = null;
      login?.stop?.();
      if (login?.id) ignoreOptional(cancel(login.id));
    },
    [],
  );
  const fail = (cause: unknown) => {
    const fallback = t("Could not connect to GitHub.", "GitHub에 연결하지 못했어요.");
    if (typeof cause === "string" && cause.includes("brew install gh")) {
      setError(
        t(
          "Install {cli} with brew install gh or add a PAT in Accounts & Vault.",
          "{cli}가 필요해요. brew install gh로 설치하거나 계정·금고에서 PAT를 등록하세요.",
          { cli: "GitHub CLI" },
        ),
      );
    } else setError(errorMessage(cause, fallback, language));
  };
  async function choose(login: string) {
    onBusy(true);
    setError("");
    await attempt(
      async () => {
        await updateDirectory((s) => connectCli(s, org, login, repository));
        await onConnected?.();
      },
      fail,
      () => onBusy(false),
    );
  }
  async function start() {
    if (session.current) return;
    const login: { id?: string; stop?: () => void } = {};
    session.current = login;
    setError("");
    setCopied(false);
    onBusy(true);
    const buffered: Progress[] = [];
    function finish() {
      login.stop?.();
      if (session.current !== login) return;
      session.current = null;
      setProgress(null);
      onBusy(false);
    }
    function receive(event: Progress) {
      if (session.current !== login) return;
      if (!login.id) {
        buffered.push(event);
        return;
      }
      if (event.id !== login.id) return;
      if (event.state === "open_failed") {
        setError(
          t(
            "Check your browser and reopen the verification page.",
            "인증 페이지를 열 수 없어요. 브라우저를 확인한 뒤 다시 열어 주세요.",
          ),
        );
        return;
      }
      if (event.state === "succeeded") {
        setError("");
        login.stop?.();
        login.stop = undefined;
        session.current = null;
        setProgress(null);
        void attempt(
          async () => {
            await updateDirectory((s) => connectGitHub(s, org, event, repository));
            signals.vaultChange.send();
            await onConnected?.();
          },
          fail,
          () => onBusy(false),
        );
      } else if (event.state === "failed" || event.state === "cancelled") {
        if (event.state === "failed") fail(event.message);
        finish();
      } else setProgress(event);
    }
    await attempt(
      async () => {
        login.stop = await listen<Progress>("t2e:gh-login", ({ payload }) => receive(payload));
        if (session.current !== login) {
          login.stop();
          return;
        }
        const started = await invoke<{ id: string }>("gh_login_start", {
          organizationId: org,
          host: "github.com",
        });
        login.id = started.id;
        if (session.current !== login) {
          await cancel(started.id);
          return;
        }
        setProgress({ id: started.id, state: "starting" });
        for (const event of buffered) receive(event);
      },
      (cause) => {
        fail(cause);
        finish();
      },
    );
  }
  const copyLabel = t("Copy code", "코드 복사");
  const copiedLabel = t("Copied", "복사됨");
  const waiting = progress?.state === "waiting_browser" ? progress : null;
  const shouldList = accounts && !manual && (accounts.length > 0 || onConnected);
  const canSignIn = !progress && accounts && !shouldList;
  const signIn = t("Sign in with GitHub", "GitHub로 로그인");
  return (
    <div className="flex flex-col items-start gap-2">
      {!accounts && (
        <output>{t("Looking for accounts…", "로그인한 계정을 확인하고 있어요…")}</output>
      )}
      {!progress && shouldList && (
        <>
          {accounts.map((login) => (
            <Button
              key={login}
              variant="outline"
              disabled={busy}
              onClick={() => void choose(login)}
            >
              {t("Connect @{login}", "@{login} 연결", { login })}
            </Button>
          ))}
          <Button variant="ghost" disabled={busy} onClick={() => setManual(true)}>
            {t("Sign in with another account", "다른 계정으로 로그인")}
          </Button>
        </>
      )}
      {canSignIn && (
        <Button variant="outline" disabled={busy} onClick={() => void start()}>
          {onConnected ? signIn : `${signIn} (gh)`}
        </Button>
      )}
      {progress?.state === "starting" && (
        <output>{t("Starting GitHub sign-in…", "GitHub 로그인을 준비하고 있어요…")}</output>
      )}
      {waiting && (
        <>
          <p>
            {t("Enter this one-time code on GitHub.", "GitHub에서 이 일회용 코드를 입력하세요.")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-base tracking-wide">{waiting.code}</code>
            <CopyButton
              variant="outline"
              size="sm"
              text={waiting.code}
              onCopied={() => setCopied(true)}
              onFailure={fail}
            >
              {copied ? copiedLabel : copyLabel}
            </CopyButton>
            <Button
              title={waiting.url}
              variant="outline"
              size="sm"
              onClick={() =>
                void attempt(async () => {
                  await invoke("gh_login_open", { id: waiting.id });
                  setError("");
                }, fail)
              }
            >
              {t("Open verification page", "인증 페이지 열기")}
            </Button>
          </div>
        </>
      )}
      {progress && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void attempt(() => cancel(progress.id), fail)}
        >
          {t("Cancel sign-in", "로그인 취소")}
        </Button>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
