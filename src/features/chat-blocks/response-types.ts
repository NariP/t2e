export const names = {
  git: "Git result",
  "pr-stack": "Pull request stack",
  review: "Design review",
  next: "Next action",
  bot: "Bot",
  "bot-tasks": "Bot tasks",
  routine: "Routine",
  journal: "Journal",
  saved: "Saved requests",
  plan: "Plan",
  flow: "Flow",
  telegram: "Telegram",
  handoff: "Handoff",
  suggestion: "Suggestion",
  diagram: "Diagram",
} as const;
export type ResponseType = keyof typeof names;
export function isResponseType(value: string): value is ResponseType {
  return Object.hasOwn(names, value);
}
