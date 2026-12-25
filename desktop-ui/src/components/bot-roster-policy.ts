import type { Text } from "@/features/organizations/language";

export function rosterLine(
  t: Text,
  {
    alerts,
    firstTitle,
    suggestions,
    showSuggestion,
    line,
  }: {
    alerts: number;
    firstTitle?: string;
    suggestions: number;
    showSuggestion: boolean;
    line: string;
  },
) {
  if (firstTitle !== undefined)
    return t("New notifications {count} · {title}", "새 알림 {count} · {title}", {
      count: alerts,
      title: firstTitle,
    });
  if (!showSuggestion) return line;
  return suggestions === 1
    ? t("1 suggestion", "제안 1개가 있어요")
    : t("{count} suggestions", "제안 {count}개가 있어요", { count: suggestions });
}

export function proposedBotsLabel(t: Text, count: number) {
  return count === 1
    ? t("1 proposed bot", "제안된 봇 1개")
    : t("{count} proposed bots", "제안된 봇 {count}개", { count });
}
