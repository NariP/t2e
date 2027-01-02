import type { Text } from "@/features/organizations/language";

export const suggestionKindLabels = (t: Text): Record<string, string> => ({
  skill: t("Skill", "스킬"),
  script: t("Script", "스크립트"),
  routine: t("Schedule", "예약"),
  bot: t("Bot", "봇"),
  assign: t("Assign to a bot", "봇에게 맡기기"),
  "bot-change": t("Change bot", "봇 바꾸기"),
  flow: t("Save flow", "플로우 저장"),
});

export const suggestionFieldLabels = (t: Text): Record<string, string> => ({
  responsibility: t("Responsibility", "담당 업무"),
  skills: t("Linked skills", "연결 스킬"),
  scope: t("Scope", "범위"),
  provider: t("Runner", "실행기"),
});

export function closedSuggestionMessage(t: Text, item?: { status?: string | null }): string {
  if (!item)
    return t(
      "This suggestion was already handled or can't be found.",
      "이미 처리했거나 찾을 수 없는 제안이에요.",
    );
  return item.status === "accepted"
    ? t("You approved this suggestion.", "승인한 제안이에요.")
    : t("You hid this suggestion.", "숨긴 제안이에요.");
}

export const percentDelta = (delta: number) => (delta >= 0 ? `+${delta}%p` : `${delta}%p`);
