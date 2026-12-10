import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
type Source = { thread: string; runner: string; file: string; error: string };
export function ExternalConversations({
  project,
  ko,
  onChange,
}: { project: string; ko: boolean; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const t = (en: string, kr: string) => (ko ? kr : en);
  async function load() {
    setSources(await invoke<Source[]>("external_sources", { project }));
  }
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await work();
        await load();
        onChange();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  useJobUpdates(() => {
    if (open) void load().catch((e) => setError(String(e)));
    onChange();
  }, "external-log-changed");
  if (!open)
    return (
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
          void load().catch((e) => setError(String(e)));
        }}
      >
        {t("External conversations", "외부 대화")}
      </Button>
    );
  return (
    <section aria-label={t("External conversations", "외부 대화")}>
      <p>
        {t(
          "Choose a Claude or Codex JSONL conversation from this repository. New messages sync here while t2e is open.",
          "이 저장소에서 작성한 Claude 또는 Codex JSONL 대화를 고르세요. 티투이가 열려 있는 동안 새 메시지를 동기화해요.",
        )}
      </p>
      <Button
        disabled={busy}
        onClick={() => void act(() => invoke("external_choose", { project }))}
      >
        {t("Link conversation file", "대화 파일 연결")}
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        {t("Close", "닫기")}
      </Button>
      {sources.map((source) => (
        <div key={source.thread}>
          <p>
            {source.runner} · {source.file}
          </p>
          {source.error && <p role="alert">{source.error}</p>}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void act(() => invoke("external_stop", { project, thread: source.thread }))
            }
          >
            {t("Stop syncing", "동기화 중지")}
          </Button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
