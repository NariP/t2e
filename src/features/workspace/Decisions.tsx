import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { mutate, query } from "./api";
type Decision = { id: string; kind: "question" | "approval"; prompt: string; choices: string[] };
type Props = { id: string; ko: boolean; revision: number; onChange: () => Promise<void> };
export function Decisions({ id, ko, revision, onChange }: Props) {
  const [cards, setCards] = useState<Decision[]>([]);
  const [text, setText] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const t = (en: string, kr: string) => (ko ? kr : en);
  function read() {
    return query<Decision[]>({ kind: "pendingDecisions", thread: id });
  }
  useEffect(() => {
    let active = true;
    void query<Decision[]>({ kind: "pendingDecisions", thread: id })
      .then((values) => {
        if (active && revision >= 0) setCards(values);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [id, revision]);
  useJobUpdates(() => {
    void read()
      .then(setCards)
      .catch((e) => setError(String(e)));
  });
  async function answer(card: Decision, value: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const response = await mutate<{ state: string }>({
          kind: "answerDecision",
          id: card.id,
          thread: id,
          answer: value,
        });
        setCards(await read());
        if (response.state === "answered") await invoke("workspace_drain", { id });
        await onChange();
        setCards(await read());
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
  const label = (card: Decision, value: string) =>
    card.kind === "approval"
      ? value === "approve"
        ? t("Approve", "승인")
        : t("Deny", "거절")
      : value;
  return (
    <>
      {cards.map((card) => (
        <fieldset key={card.id} aria-label={t("Decision required", "응답 필요")}>
          <legend>{card.prompt}</legend>
          {card.choices.map((v) => (
            <Button key={v} disabled={busy} onClick={() => void answer(card, v)}>
              {label(card, v)}
            </Button>
          ))}
          {!card.choices.length && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void answer(card, text[card.id] ?? "");
              }}
            >
              <Label>
                {t("Your answer", "내 답변")}
                <Textarea
                  value={text[card.id] ?? ""}
                  onChange={(e) => setText({ ...text, [card.id]: e.target.value })}
                />
              </Label>
              <Button type="submit" disabled={busy || !text[card.id]?.trim()}>
                {t("Answer question", "질문에 답하기")}
              </Button>
            </form>
          )}
        </fieldset>
      ))}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
