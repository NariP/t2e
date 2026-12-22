import { phoneRoute } from "./phone-panels.ts";
import { slashCommands } from "./slash-commands.ts";

type Run = "panel" | "rename" | "code" | "archive" | "handoff" | "page" | "new" | "prompt";
export type PhoneCommand = {
  name: string;
  label: string;
  description: string;
  run: Run;
  panel?: string;
  page?: string;
  prompt?: string;
};

const ownRun: Record<string, Run> = { rename: "rename", changes: "code" };
const phonePages = ["inbox"];

function phoneRun(c: (typeof slashCommands)[number]): Partial<PhoneCommand> | null {
  if ("panel" in c)
    return phoneRoute(c.panel) ? { run: ownRun[c.name] ?? "panel", panel: c.panel } : null;
  if ("page" in c) return phonePages.includes(c.page) ? { run: "page", page: c.page } : null;
  if ("prompt" in c) return c.name === "storage" ? { run: "prompt", prompt: c.prompt } : null;
  return c.action === "new" ? { run: "new" } : null;
}

const phoneOnly: PhoneCommand[] = [
  {
    name: "archive",
    label: "대화 보관",
    description: "이 대화를 보관함으로 옮기기",
    run: "archive",
  },
  { name: "handoff", label: "결과 전달", description: "다른 프로젝트에 결과 전달", run: "handoff" },
];

export const phoneCommands: PhoneCommand[] = [
  ...slashCommands.flatMap((c): PhoneCommand[] => {
    const how = phoneRun(c);
    if (!how?.run) return [];
    return [{ name: c.name, label: c.label, description: c.description, ...how, run: how.run }];
  }),
  ...phoneOnly,
];

export function phoneCommand(text: string) {
  const word = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!word.startsWith("/")) return undefined;
  return phoneCommands.find((c) => `/${c.name}` === word);
}

export function matchPhoneCommands(text: string) {
  const q = text.trim().slice(1).toLowerCase();
  return phoneCommands.filter((c) => c.name.startsWith(q) || c.label.includes(q));
}
