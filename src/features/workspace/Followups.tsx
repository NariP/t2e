import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import type { RunnerId } from "../onboarding/model";
import { mutate, query } from "./api";
interface Row {
  id: number;
  text: string;
  state: "held" | "running" | "ready" | "failed";
  error: string;
}
interface Props {
  id: string;
  ko: boolean;
  runner: RunnerId;
  model: string;
  effort: string;
}
export function Followups({ id, ko, runner, model, effort }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [text, setText] = useState("");
  const [edit, setEdit] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, kr: string) => (ko ? kr : en);
  const read = () => query<Row[]>({ kind: "followups", id });
  async function reload() {
    setRows(await read());
  }
  useJobUpdates(() => {
    void reload().catch((e) => setError(String(e)));
  });
  useEffect(() => {
    let live = true;
    void query<Row[]>({ kind: "followups", id })
      .then((v) => {
        if (live) setRows(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  function kick() {
    void invoke("workspace_drain", { id })
      .then(reload)
      .catch((e) => setError(String(e)));
  }
  async function control(row: number, op: string) {
    setPending(true);
    setError("");
    await attempt(
      async () => {
        await mutate({ kind: "queueControl", thread: id, id: row, op, text });
        await reload();
        if (["first", "release", "retry"].includes(op)) kick();
        if (op === "edit") {
          setEdit(null);
          setText("");
        }
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setPending(false);
      },
    );
  }
  async function add() {
    if (edit !== null) {
      await control(edit, "edit");
      return;
    }
    if (/^\s*(?:\/key(?:\s|$)|키\s*추가)/iu.test(text)) {
      setText("");
      setError(t("Open secure key entry in chat.", "채팅의 보안 키 입력창을 열어주세요."));
      return;
    }
    setPending(true);
    setError("");
    await attempt(
      async () => {
        await mutate({
          kind: "queueMessage",
          id,
          text,
          options: { runner, model, effort: effort || null },
        });
        setText("");
        await reload();
        kick();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setPending(false);
      },
    );
  }
  return (
    <section aria-label={t("Follow-up queue", "대기 메시지")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Label>
          {t("Follow-up message", "추가 메시지")}
          <Textarea value={text} onChange={(e) => setText(e.target.value)} />
        </Label>
        <Button type="submit" disabled={pending || !text.trim()}>
          {edit !== null
            ? t("Save changes", "수정 저장")
            : t("Queue message", "메시지 대기열에 추가")}
        </Button>
        {edit !== null && (
          <Button
            variant="ghost"
            onClick={() => {
              setEdit(null);
              setText("");
            }}
          >
            {t("Cancel", "취소")}
          </Button>
        )}
      </form>
      {rows.map((r) => (
        <article key={r.id}>
          <p>{r.text}</p>
          <p>{r.error || r.state}</p>
          {(r.state === "ready" || r.state === "held") && (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setEdit(r.id);
                  setText(r.text);
                }}
              >
                {t("Edit", "수정")}
              </Button>
              <Button variant="ghost" onClick={() => void control(r.id, "first")}>
                {t("Send first", "먼저 보내기")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => void control(r.id, r.state === "held" ? "release" : "hold")}
              >
                {r.state === "held" ? t("Release", "다시 대기") : t("Hold", "잡아 두기")}
              </Button>
            </>
          )}
          {r.state === "failed" && (
            <Button onClick={() => void control(r.id, "retry")}>
              {t("Retry delivery", "전송 재시도")}
            </Button>
          )}
          {r.state !== "running" && (
            <Button variant="ghost" onClick={() => void control(r.id, "delete")}>
              {t("Remove queued message", "대기 메시지 삭제")}
            </Button>
          )}
        </article>
      ))}
      {rows.length > 0 && (
        <Button variant="outline" onClick={kick}>
          {t("Resume queue", "대기열 이어하기")}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
