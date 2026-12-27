import { type Text, useText } from "@/features/organizations/language";
import { openCaptureSource } from "@/lib/capture-records";
import { modelLabel } from "@/lib/model-tiers";
import { z } from "zod";
import { Button } from "../ui/button";
import { ChatNext } from "./next";
import type { Option } from "./next-actions";
import "../bots.css";
import { withKeys } from "@/lib/keys";

export const reviewSchema = z.object({
  verdict: z.enum(["pass", "fix", "unclear"]),
  summary: z.string().max(400).optional().default(""),
  issues: z
    .array(
      z.object({ text: z.string().max(600), where: z.string().max(300).optional().default("") }),
    )
    .max(12)
    .default([]),
  round: z.number().int().min(1).max(9).default(1),
  design: z.string().max(100),
  review: z.string().max(100),
  title: z.string().max(200).optional().default(""),
  model: z.string().max(100).nullable().optional(),
  state: z.string().max(20).optional().default(""),
});
type Review = z.infer<typeof reviewSchema>;

function reviewChip(t: Text, review: Review) {
  if (review.verdict === "unclear")
    return { tone: "warn", label: t("Review unconfirmed", "점검 미확인") };
  if (review.verdict === "pass") return { tone: "ok", label: t("Passed", "통과") };
  if (review.state === "decide") return { tone: "err", label: t("Decision needed", "결정 필요") };
  return {
    tone: "warn",
    label: t("To fix {count}", "고칠 것 {count}", { count: review.issues.length }),
  };
}
function reviewChoices(t: Text, review: Review): Option[] {
  const stop: Option = {
    type: "reply",
    label: t("Stop here", "여기서 멈추기"),
    prompt: t(
      "Stop this design here. Do not assign implementation. (Design task {id})",
      "이 설계는 여기서 멈춰 줘. 구현은 맡기지 마. (설계 작업 {id})",
      { id: review.design },
    ),
  };
  if (review.verdict === "unclear" && review.state === "unclear") {
    return [
      {
        type: "reply",
        label: t("Continue without review", "점검 없이 진행"),
        prompt: t(
          "Proceed without a review this time. Assign implementation based on the completed design. (Design task {id})",
          "이번 설계는 점검 없이 진행해 줘. 완성된 설계에 따라 구현을 맡겨 줘. (설계 작업 {id})",
          { id: review.design },
        ),
      },
      stop,
    ];
  }
  if (review.state !== "decide" || review.verdict !== "fix") return [];
  return [
    {
      type: "reply",
      label: t("Continue with the rest applied", "남은 것도 반영해서 진행"),
      prompt: t(
        "Include the remaining design review feedback and assign implementation. (Design task {id})",
        "설계 점검에서 남은 것도 반영해서 구현을 맡겨 줘. (설계 작업 {id})",
        { id: review.design },
      ),
    },
    {
      type: "reply",
      label: t("Continue without them this time", "이번엔 빼고 진행"),
      prompt: t(
        "Skip the remaining design review feedback this time and assign implementation as designed. (Design task {id})",
        "설계 점검에서 남은 것은 이번엔 빼고 설계대로 구현을 맡겨 줘. (설계 작업 {id})",
        { id: review.design },
      ),
    },
    stop,
  ];
}

export function ChatReview({
  review,
  sessionId,
  messageId,
  canExecute,
}: { review: Review; sessionId: string; messageId: string; canExecute: boolean }) {
  const t = useText();
  const choices = reviewChoices(t, review);
  const chip = reviewChip(t, review);
  const title = review.title.replace(/^.*? · /, "");
  return (
    <section
      className="chat-block review-card"
      aria-label={t("Design review result", "설계 점검 결과")}
    >
      <header>
        <span className={`review-chip is-${chip.tone}`}>{chip.label}</span>
        {review.model && <span className="bot-task-model">{modelLabel(review.model, t)}</span>}
        <small>
          {t("Design review", "설계 점검")} ·{" "}
          {t("Round {round}", "{round}차", { round: review.round })}
        </small>
      </header>
      {title && <h4>{title}</h4>}
      {review.summary && <p className="review-summary">{review.summary}</p>}
      {review.issues.length > 0 && (
        <ol className="review-issues">
          {withKeys(review.issues, (i) => `${i.where ?? ""}:${i.text}`).map(({ key, item: i }) => (
            <li key={key}>
              {i.text}
              {i.where && <small>{i.where}</small>}
            </li>
          ))}
        </ol>
      )}
      {choices.length > 0 && (
        <ChatNext
          exclusive
          sessionId={sessionId}
          messageId={messageId}
          canExecute={canExecute}
          options={choices}
        />
      )}
      <div className="review-actions">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => openCaptureSource({ sessionId: review.review, messageId: "" })}
        >
          {t("Open review chat", "점검 대화 열기")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => openCaptureSource({ sessionId: review.design, messageId: "" })}
        >
          {t("Open design chat", "설계 대화 열기")}
        </Button>
      </div>
    </section>
  );
}
