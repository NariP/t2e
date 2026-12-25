import type { Text } from "@/features/organizations/language";
import { phoneRoute } from "./phone-panels.ts";
import { listedSlashCommands, type slashCommands } from "./slash-commands.ts";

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

function phoneOnly(t: Text): PhoneCommand[] {
  return [
    {
      name: "archive",
      label: t("Archive the chat", "대화 보관"),
      description: t("Move this chat to the archive", "이 대화를 보관함으로 옮기기"),
      run: "archive",
    },
    {
      name: "handoff",
      label: t("Hand off results", "결과 전달"),
      description: t("Send results to another project", "다른 프로젝트에 결과 전달"),
      run: "handoff",
    },
  ];
}

export function phoneCommands(t: Text): PhoneCommand[] {
  return [
    ...listedSlashCommands(t).flatMap((c): PhoneCommand[] => {
      const how = phoneRun(c);
      if (!how?.run) return [];
      return [{ name: c.name, label: c.label, description: c.description, ...how, run: how.run }];
    }),
    ...phoneOnly(t),
  ];
}

export function phoneCommand(text: string, t: Text) {
  const word = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!word.startsWith("/")) return undefined;
  return phoneCommands(t).find((c) => `/${c.name}` === word);
}

export function matchPhoneCommands(text: string, t: Text) {
  const q = text.trim().slice(1).toLowerCase();
  return phoneCommands(t).filter((c) => c.name.startsWith(q) || c.label.includes(q));
}
