import type { BotMood } from "@/components/bot-avatar";
import type { Text } from "@/features/organizations/language";
import { type BotRow, type BotState, relativeTime } from "@/lib/bots";

function moods(t: Text): Record<BotMood, string> {
  return {
    wait: t("Waiting for a decision", "결정 대기"),
    blocked: t("Blocked", "막힘"),
    fail: t("Failed", "실패"),
    work: t("Working", "작업 중"),
    done: t("Just finished", "방금 끝냄"),
    think: t("Thinking", "생각 중"),
    paused: t("Stopped", "멈춤"),
    sleep: t("Sleeping", "자는 중"),
    idle: t("Idle", "쉬는 중"),
  };
}

export function railBotLabel(t: Text, bot: BotRow, state: BotState, alerts: number) {
  if (alerts)
    return t("{name} · {count} new notifications", "{name} · 새 알림 {count}", {
      name: bot.name,
      count: alerts,
    });
  const mood = bot.status === "paused" ? t("Paused", "일시정지") : moods(t)[state.mood];
  const label = t("{name} · {mood}", "{name} · {mood}", { name: bot.name, mood });
  if (!state.at) return label;
  return t("{label} · {time}", "{label} · {time}", { label, time: relativeTime(t, state.at) });
}

export function moreBotsLabels(t: Text, names: string[]) {
  const count = names.length;
  return {
    tooltip: t("{count} more bots: {names}", "봇 {count}개 더: {names}", {
      count,
      names: names.join(", "),
    }),
    button: t("Show {count} more bots", "봇 {count}개 더 보기", { count }),
  };
}
