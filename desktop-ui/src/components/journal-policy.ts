import type { Text } from "@/features/organizations/language";
import type { JournalPeriod, TodoStatus } from "@/lib/journal-view";

export type MemoryScopeKind = "personal" | "org" | "project" | "person";
export type MemoryNamespace = "fact" | "preference" | "do_not";

export const scopeLabels = (t: Text): Record<MemoryScopeKind, string> => ({
  personal: t("Personal", "개인"),
  org: t("Organization", "조직"),
  project: t("Project", "프로젝트"),
  person: t("Person", "인물"),
});

export const namespaceLabels = (t: Text): Record<MemoryNamespace, string> => ({
  fact: t("Fact", "사실"),
  preference: t("Preference", "선호"),
  do_not: t("Don't", "금지"),
});

const briefTitles = (t: Text): Record<JournalPeriod, string> => ({
  day: t("Today's to-dos", "오늘 할 일"),
  week: t("This week's to-dos", "주간 할 일"),
  month: t("This month's to-dos", "월간 할 일"),
});

export const todoStatusOptions = (t: Text): { value: TodoStatus; label: string }[] => [
  { value: "todo", label: t("To-do", "할 일") },
  { value: "in-progress", label: t("In progress", "진행 중") },
  { value: "waiting", label: t("Waiting", "대기") },
  { value: "done", label: t("Done", "완료") },
];

const options = <K extends string>(labels: Record<K, string>) =>
  (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));

export const scopeOptions = (t: Text) => options(scopeLabels(t));
export const namespaceOptions = (t: Text) => options(namespaceLabels(t));

export const scopeFilterOptions = (t: Text) => [
  { value: "all", label: t("All scopes", "모든 범위") },
  ...scopeOptions(t),
];

export const namespaceFilterOptions = (t: Text) => [
  { value: "all", label: t("All kinds", "모든 분류") },
  ...namespaceOptions(t),
];

export const recordKindOptions = (t: Text) => [
  { value: "all", label: t("All records", "전체 기록") },
  { value: "todo", label: t("To-do", "할 일") },
  { value: "journal", label: t("Journal", "일지") },
];

export function journalTitle(
  t: Text,
  {
    brief,
    period,
    readOnly,
    compact,
    todoOnly,
  }: {
    brief: boolean;
    period: JournalPeriod;
    readOnly: boolean;
    compact: boolean;
    todoOnly: boolean;
  },
) {
  if (brief) return briefTitles(t)[period];
  if (readOnly) return t("Journal & To-dos", "일지·투두");
  if (compact) return t("Today's to-dos", "오늘 할 일");
  return todoOnly ? t("To-do", "할 일") : t("Journal & To-dos", "일지·투두");
}

export function emptyColumn(t: Text, status: TodoStatus) {
  const empty: Record<TodoStatus, string> = {
    todo: t("No to-dos.", "할 일 항목이 없어요."),
    "in-progress": t("Nothing in progress.", "진행 중 항목이 없어요."),
    waiting: t("Nothing waiting.", "대기 항목이 없어요."),
    done: t("Nothing done yet.", "완료 항목이 없어요."),
  };
  return empty[status];
}

export function draftScope(project: string, org: string): MemoryScopeKind {
  if (project) return "project";
  return org === "personal" ? "personal" : "org";
}

export function journalLayout(embedded: boolean, compact: boolean) {
  if (embedded) return "journal-embedded";
  return compact ? "today-todos" : "tool-pane journal-page";
}
