import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { attempt } from "../../lib/attempt";
import type { Language, RunnerId } from "../onboarding/model";
export function selectedSuggestion(text: string) {
  return (
    text
      .trim()
      .match(
        /^(?:\/suggestion|open suggestion|show suggestion|제안\s*(?:보기|열기))\s+(.+)$/iu,
      )?.[1]
      ?.trim() ?? null
  );
}
type Chosen = {
  id: number;
  title: string;
  kind: "skill" | "script" | "routine" | "bot";
  state: "pending" | "saved" | "dismissed";
  steps: string[];
};
export function ProposalCard({
  organization,
  thread,
  language,
  runner,
}: { organization: string; thread: string; language: Language; runner: RunnerId }) {
  const [card, setCard] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ko = language === "ko";
  useEffect(() => {
    let live = true;
    void invoke<Chosen | null>("today_control", {
      organization,
      action: { kind: "selectedSuggestion", thread },
    })
      .then((r) => {
        if (live) setCard(r);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [organization, thread]);
  async function decide(decision: "save" | "dismiss") {
    if (!card) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setCard(
          await invoke("today_control", {
            organization,
            action: { kind: "decideSuggestion", thread, id: card.id, decision, runner },
          }),
        );
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const kinds = { skill: "스킬", script: "스크립트", routine: "루틴", bot: "봇" };
  if (!card) return error ? <p role="alert">{error}</p> : null;
  return (
    <Card aria-label={ko ? "선택한 제안" : "Selected suggestion"}>
      <CardHeader>
        <CardTitle>
          {ko ? kinds[card.kind] : card.kind} · {card.title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {card.steps.length > 0 && (
          <ol>
            {card.steps.map((step, i) => (
              <li key={`${i}-${step}`}>{step}</li>
            ))}
          </ol>
        )}
        {card.state === "pending" ? (
          <>
            <Button disabled={busy} onClick={() => void decide("save")}>
              {ko ? "요청 초안으로 저장" : "Save as request draft"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void decide("dismiss")}>
              {ko ? "제안 닫기" : "Dismiss suggestion"}
            </Button>
          </>
        ) : (
          <p>
            {card.state === "saved"
              ? ko
                ? "요청 초안에 저장했어요."
                : "Saved to request drafts."
              : ko
                ? "제안을 닫았어요."
                : "Suggestion dismissed."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
