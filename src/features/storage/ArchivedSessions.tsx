import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
import { formatBytes } from "./chat";
type Archived = { id: string; title: string; bytes: number };
type Review = {
  ticket: string;
  sessions: Archived[];
  attachments: { name: string; bytes: number; digest: string }[];
};
export function ArchivedSessions({ language }: { language: "ko" | "en" }) {
  const [rows, setRows] = useState<Archived[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  useEffect(() => {
    let live = true;
    invoke<Archived[]>("archived_report")
      .then((v) => {
        if (live) setRows(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  async function run() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (review) {
          await invoke("archived_clean", { ticket: review.ticket });
          setRows(await invoke<Archived[]>("archived_report"));
          setSelected([]);
          setReview(null);
        } else setReview(await invoke<Review>("archived_preview", { selected }));
      },
      async (e) => {
        setError(String(e));
        setReview(null);
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Archived conversations", "보관한 대화")}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 && !error && (
          <p>{t("No archived conversations.", "보관한 대화가 없어요.")}</p>
        )}
        {rows.map((row) => (
          <Label key={row.id}>
            <Input
              type="checkbox"
              disabled={busy}
              checked={selected.includes(row.id)}
              onChange={() => {
                setReview(null);
                setSelected((s) =>
                  s.includes(row.id) ? s.filter((id) => id !== row.id) : [...s, row.id],
                );
              }}
            />
            {row.title} · {formatBytes(row.bytes)}
          </Label>
        ))}
        {review && (
          <>
            <h3>{t("Conversations and attachments to remove", "삭제할 대화와 전용 첨부")}</h3>
            <ul>
              {review.sessions.map((s) => (
                <li key={s.id}>{s.title}</li>
              ))}
              {review.attachments.map((a) => (
                <li key={a.digest}>
                  {a.name} · {formatBytes(a.bytes)}
                </li>
              ))}
            </ul>
            <Button variant="outline" onClick={() => setReview(null)}>
              {t("Cancel", "취소")}
            </Button>
          </>
        )}
        {selected.length > 0 && (
          <Button
            variant={review ? "destructive" : "outline"}
            disabled={busy}
            onClick={() => void run()}
          >
            {review
              ? t("Remove conversations", "대화 정리 실행")
              : t("Review conversations", "대화 정리 내용 확인")}
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
