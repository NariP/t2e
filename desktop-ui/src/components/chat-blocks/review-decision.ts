import { parseBlock } from "@/lib/chat-blocks";
import { optionalSync } from "@/lib/error-text";
import type { Text } from "@/lib/translation";
import { z } from "zod";

const replySchema = z.object({
  design: z.string().min(1).max(100),
  decision: z.enum(["apply_rest", "omit_rest", "without_review", "stop"]),
});

const prefix = "```t2e-review-decision\n";
const suffix = "\n```";

export function reviewDecision(design: string, decision: z.infer<typeof replySchema>["decision"]) {
  return prefix + JSON.stringify({ design, decision }) + suffix;
}

export function reviewDecisionText(t: Text, text: string) {
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) return null;
  const reply = optionalSync(() =>
    parseBlock(replySchema, text.slice(prefix.length, -suffix.length)),
  );
  if (!reply) return null;
  const { design, decision } = reply;
  switch (decision) {
    case "apply_rest":
      return t(
        "Apply the remaining review points and delegate implementation. (Design task {design})",
        "설계 점검에서 남은 것도 반영해서 구현을 맡겨 줘. (설계 작업 {design})",
        { design },
      );
    case "omit_rest":
      return t(
        "Leave out the remaining review points this time and delegate implementation as designed. (Design task {design})",
        "설계 점검에서 남은 것은 이번엔 빼고 설계대로 구현을 맡겨 줘. (설계 작업 {design})",
        { design },
      );
    case "without_review":
      return t(
        "Skip the review this time and delegate implementation based on the completed design. (Design task {design})",
        "이번 설계는 점검 없이 진행해 줘. 완성된 설계에 따라 구현을 맡겨 줘. (설계 작업 {design})",
        { design },
      );
    case "stop":
      return t(
        "Stop here. Do not delegate implementation. (Design task {design})",
        "이 설계는 여기서 멈춰 줘. 구현은 맡기지 마. (설계 작업 {design})",
        { design },
      );
  }
}
