import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";

type Row = {
  id: string;
  state: string;
  thread: string | null;
  threadTitle: string | null;
  device: string;
  prompt: string;
  response: string | null;
};
const command = <T,>(action: Record<string, unknown>) => invoke<T>("remote_control", { action });
export function ClientRequests({ org, ko }: { org: string; ko: boolean }) {
  const [rows, setRows] = useState<Row[]>([]);
  const latest = useRef(0);
  const [reply, setReply] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = useId();
  const t = (en: string, kr: string) => (ko ? kr : en);
  const refresh = useCallback(async () => {
    const revision = ++latest.current;
    try {
      const list = await command<Row[]>({ kind: "clientInbox", org });
      if (latest.current === revision) setRows(list);
    } catch (cause) {
      if (latest.current === revision) setError(String(cause));
    }
  }, [org]);
  useEffect(() => {
    void refresh();
    return () => {
      latest.current++;
    };
  }, [refresh]);
  async function run(action: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await command({ ...action, org });
        await refresh();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <section>
      <h3>{t("External client requests", "외부 클라이언트 요청")}</h3>
      <Button variant="ghost" disabled={busy} onClick={refresh}>
        {t("Refresh requests", "요청 새로고침")}
      </Button>
      {error && <p role="alert">{error}</p>}
      {rows.map((row) => (
        <article key={row.id}>
          <strong>
            {row.device}
            {row.threadTitle ? ` · ${row.threadTitle}` : ""}
          </strong>
          <p>{row.prompt}</p>
          <p>{row.state}</p>
          {row.response && <p>{row.response}</p>}
          {row.thread && row.state === "pending" && (
            <Button
              disabled={busy}
              onClick={() => run({ kind: "acceptClientRequest", id: row.id })}
            >
              {t("Add to conversation draft", "대화 초안에 추가")}
            </Button>
          )}
          {row.thread && row.state === "accepted" && (
            <>
              <Label htmlFor={label + row.id}>{t("Reviewed response", "검토한 답변")}</Label>
              <textarea
                id={label + row.id}
                maxLength={32768}
                value={reply[row.id] || ""}
                onChange={(e) => setReply({ ...reply, [row.id]: e.target.value })}
              />
              <Button
                disabled={busy || !reply[row.id]?.trim()}
                onClick={() =>
                  run({ kind: "respondClientRequest", id: row.id, text: reply[row.id] })
                }
              >
                {t("Share reviewed response", "검토한 답변 공유")}
              </Button>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
