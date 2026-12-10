import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { query } from "./api";
type Review = { request: string; stage: string; paths: string[] };
export function MutualReview({
  id,
  ko,
  onDone,
}: { id: string; ko: boolean; onDone: () => Promise<void> }) {
  const [paths, setPaths] = useState<string[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [saved, setSaved] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const load = () => query<Review | null>({ kind: "latestReview", id });
  useEffect(() => {
    let live = true;
    Promise.all([
      invoke<{ path: string }[]>("project_git", { thread: id, action: "changes", path: null }),
      query<Review | null>({ kind: "latestReview", id }),
    ])
      .then(([files, prior]) => {
        if (live) {
          setPaths(files.map((v) => v.path));
          setSaved(prior);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  const t = (en: string, kr: string) => (ko ? kr : en);
  async function start(resume: boolean) {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const existing = resume ? saved : null;
        await invoke("workspace_review", {
          request: {
            thread: id,
            paths: existing?.paths ?? selection,
            request: existing?.request ?? crypto.randomUUID(),
          },
        });
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        try {
          setSaved(await load());
          await onDone();
        } catch (e) {
          setError(String(e));
        }
        setBusy(false);
        guard.current = false;
      },
    );
  }
  return (
    <section aria-label={t("Mutual review", "상호 리뷰")}>
      <h3>{t("Mutual review", "상호 리뷰")}</h3>
      <p>
        {t(
          "Claude reviews the selected changes. Codex checks the changes and Claude’s findings.",
          "Claude가 선택한 변경을 읽고 Codex가 같은 변경과 Claude의 의견을 검토해요.",
        )}
      </p>
      {paths.map((path) => (
        <label key={path}>
          <input
            type="checkbox"
            checked={selection.includes(path)}
            disabled={busy}
            onChange={(e) =>
              setSelection((old) =>
                e.target.checked ? [...old, path] : old.filter((p) => p !== path),
              )
            }
          />
          {path}
        </label>
      ))}
      {saved?.stage === "running" && !busy && (
        <output>
          {t(
            "Review delivery is unconfirmed. Check the conversation before starting again.",
            "실행기 응답을 확인하지 못했어요. 다시 시작하기 전에 대화 기록을 확인하세요.",
          )}
        </output>
      )}
      {saved?.stage === "peer" && (
        <Button disabled={busy} onClick={() => void start(true)}>
          {t("Continue peer review", "두 번째 리뷰 이어가기")}
        </Button>
      )}
      <Button disabled={busy || !selection.length} onClick={() => void start(false)}>
        {t("Start read-only reviews", "읽기 전용 리뷰 시작")}
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
