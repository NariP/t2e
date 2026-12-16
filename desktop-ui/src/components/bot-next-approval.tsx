import { attempt } from "@/lib/attempt";
import { type BotRow, refreshBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";

const risks: Record<string, string> = {
  publish: "게시",
  merge: "병합",
  send: "전송",
  "delete-outside": "외부 삭제",
  read: "읽기",
};
const phases: Record<string, string> = { design: "설계", review: "점검", build: "구현" };

export function BotNextApproval({ bot, canExecute }: { bot: BotRow; canExecute: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!bot.next?.length) return null;
  const isDisabled = !canExecute || bot.status !== "active" || busy;
  async function decide(gateId: string, approve: boolean) {
    if (isDisabled) return;
    setBusy(true);
    setError("");
    await attempt(
      () =>
        call("bot_control", {
          projectId: "",
          operation: "decideNext",
          input: { id: bot.id, gateId, approve },
        }),
      (e) => setError(errorMessage(e, "다음 작업 결정을 저장하지 못했어요.")),
      () => {
        refreshBots();
        setBusy(false);
      },
    );
  }
  return (
    <section className="bot-next-approval" aria-label="다음 작업 승인">
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {bot.next.map((gate) => (
        <article key={gate.id} className="chat-block review-card">
          <header>
            {gate.project} · {phases[gate.phase] ?? gate.phase} ·{" "}
            {risks[gate.risk] ?? "위험 확인 필요"}
          </header>
          <h4>{gate.design ? "모두 추천안대로 할까요?" : "이 작업을 진행할까요?"}</h4>
          <p>{gate.text}</p>
          <p>추천안 · {gate.recommendation}</p>
          <div className="review-actions">
            <Button
              type="button"
              size="sm"
              disabled={isDisabled}
              onClick={() => void decide(gate.id, true)}
            >
              승인하고 진행
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isDisabled}
              onClick={() => void decide(gate.id, false)}
            >
              거절
            </Button>
          </div>
        </article>
      ))}
    </section>
  );
}
