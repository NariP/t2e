import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { attempt } from "../../lib/attempt";
import { GitCards } from "./GitCards";
import type { Language } from "./language";

interface Isolation {
  active: boolean;
  path: string | null;
}
interface Change {
  status: string;
  path: string;
}
interface FileContent {
  diff: string;
  text: string | null;
  path: string;
}
function call<T>(thread: string, action: string, path?: string) {
  return invoke<T>("project_git", { thread, action, path: path ?? null });
}

export function ProjectGit({
  thread,
  language,
  expanded = false,
}: { thread: string; language: Language; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  return (
    <>
      <Button
        data-shortcut="changes"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {language === "ko" ? "코드와 작업 트리" : "Code and worktree"}
      </Button>
      {open && <RepositoryTools key={thread} thread={thread} language={language} />}
    </>
  );
}
function RepositoryTools({ thread, language }: { thread: string; language: Language }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [state, setState] = useState<Isolation | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const [github, setGithub] = useState<{ login: string; repository: string } | null>(null);
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([call<Isolation>(thread, "status"), call<Change[]>(thread, "changes")])
      .then(([s, items]) => {
        if (live) {
          setState(s);
          setChanges(items);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [thread]);
  async function work(f: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await f();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function change(action: string) {
    await work(async () => {
      const s = await call<Isolation>(thread, action);
      setState(s);
      setFile(null);
      setConfirm(false);
      setChanges(await call<Change[]>(thread, "changes"));
    });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Project changes", "프로젝트 변경 사항")}</CardTitle>
      </CardHeader>
      <CardContent>
        <GitCards thread={thread} language={language} />
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void work(async () => {
              setGithub(null);
              setGithub(await invoke("project_github_account", { thread }));
            })
          }
        >
          {t("Check GitHub CLI account", "GitHub CLI 계정 확인")}
        </Button>
        {github && (
          <output>
            {github.login} · {github.repository}
          </output>
        )}
        {state && (
          <>
            <p>
              {state.active
                ? t("Running in an isolated worktree", "격리된 작업 트리에서 실행 중")
                : t("Running in the project folder", "프로젝트 폴더에서 실행 중")}
            </p>
            {state.path && <p>{state.path}</p>}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void change(state.active ? "source" : "isolate")}
            >
              {state.active
                ? t("Use project folder", "프로젝트 폴더 사용")
                : t("Use isolated worktree", "격리 작업 트리 사용")}
            </Button>
            {state.path && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirm(true)}>
                {t("Remove worktree…", "작업 트리 제거…")}
              </Button>
            )}
            {confirm && (
              <fieldset>
                <legend>{t("Remove this clean worktree?", "이 작업 트리를 제거할까요?")}</legend>
                <Button disabled={busy} onClick={() => void change("remove")}>
                  {t("Remove clean worktree", "변경 없는 작업 트리 제거")}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
                  {t("Cancel", "취소")}
                </Button>
              </fieldset>
            )}
          </>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => void change("status")}>
          {t("Refresh changes", "변경 사항 새로고침")}
        </Button>
        {!changes.length && state && !error && (
          <p>{t("No changed files.", "변경 파일이 없어요.")}</p>
        )}
        <ul>
          {changes.map((item) => (
            <li key={item.path}>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void work(async () => setFile(await call<FileContent>(thread, "file", item.path)))
                }
              >
                {item.path}
              </Button>{" "}
              <code>{item.status}</code>
            </li>
          ))}
        </ul>
        {file && (
          <section aria-label={file.path}>
            <h3>{file.path}</h3>
            {file.diff && (
              <>
                <h4>Diff</h4>
                <pre>{file.diff}</pre>
              </>
            )}
            {file.text !== null && (
              <>
                <h4>{t("File contents", "파일 내용")}</h4>
                <pre>{file.text}</pre>
              </>
            )}
          </section>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
