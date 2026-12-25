import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { type BotRow, refreshBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { Button } from "./ui/button";

const riskLabels = (t: Text): Record<string, string> => ({
  publish: t("Publish", "게시"),
  merge: t("Merge", "병합"),
  send: t("Send", "전송"),
  "delete-outside": t("Delete outside", "외부 삭제"),
  read: t("Read", "읽기"),
});
const phaseLabels = (t: Text): Record<string, string> => ({
  design: t("Design", "설계"),
  review: t("Review", "점검"),
  build: t("Build", "구현"),
});

export function BotNextApproval({ bot, canExecute }: { bot: BotRow; canExecute: boolean }) {
  const t = useText();
  const { busy, error, run: execute } = useAction("");
  if (!bot.next?.length) return null;
  const risks = riskLabels(t);
  const phases = phaseLabels(t);
  const isDisabled = !canExecute || bot.status !== "active" || busy;
  async function decide(gateId: string, approve: boolean) {
    if (isDisabled) return;
    await execute(
      () =>
        call("bot_control", {
          projectId: "",
          operation: "decideNext",
          input: { id: bot.id, gateId, approve },
        }).finally(refreshBots),
      (e) =>
        errorMessage(e, {
          en: "Could not save the decision on the next task.",
          ko: "다음 작업 결정을 저장하지 못했어요.",
        }),
    );
  }
  return (
    <section
      className="bot-next-approval"
      aria-label={t("Approve the next task", "다음 작업 승인")}
    >
      <ErrorLine>{error}</ErrorLine>
      {bot.next.map((gate) => (
        <article key={gate.id} className="chat-block review-card">
          <header>
            {gate.project} · {phases[gate.phase] ?? gate.phase} ·{" "}
            {risks[gate.risk] ?? t("Check the risk", "위험 확인 필요")}
          </header>
          <h4>
            {gate.design
              ? t("Go with all the recommendations?", "모두 추천안대로 할까요?")
              : t("Go ahead with this task?", "이 작업을 진행할까요?")}
          </h4>
          <p>{gate.text}</p>
          <p>{t("Recommendation · {text}", "추천안 · {text}", { text: gate.recommendation })}</p>
          <div className="review-actions">
            <Button
              type="button"
              size="sm"
              disabled={isDisabled}
              onClick={() => void decide(gate.id, true)}
            >
              {t("Approve and continue", "승인하고 진행")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isDisabled}
              onClick={() => void decide(gate.id, false)}
            >
              {t("Deny", "거절")}
            </Button>
          </div>
        </article>
      ))}
    </section>
  );
}
