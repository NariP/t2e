import type { Text } from "@/features/organizations/language";

export const moodLabels = (t: Text): Record<string, string> => ({
  wait: t("Waiting for a decision", "결정 대기"),
  fail: t("Failed", "실패"),
  work: t("Working", "작업 중"),
  done: t("Just finished", "방금 끝냄"),
  think: t("Thinking", "생각 중"),
  paused: t("Stopped", "멈춤"),
  idle: t("Idle", "쉬는 중"),
});

export const botSaveFailed = {
  en: "Could not save the bot settings.",
  ko: "봇 설정을 저장하지 못했어요.",
};

export function missingBotText(t: Text, loaded: boolean) {
  return loaded
    ? t(
        "Couldn't find this bot. It's hidden or can't be viewed on this device.",
        "이 봇을 찾지 못했어요. 숨겼거나 이 기기에서 볼 수 없는 봇이에요.",
      )
    : t("Loading bot info…", "봇 정보를 불러오는 중…");
}
