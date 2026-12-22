import { slashCommands } from "./slash-commands.ts";

type Run =
  | "create"
  | "workflow"
  | "resume"
  | "rename"
  | "archive"
  | "handoff"
  | "page"
  | "code"
  | "new"
  | "prompt";
export type PhoneCommand = {
  name: string;
  label: string;
  description: string;
  run: Run;
  page?: string;
  prompt?: string;
};

const shared: Record<string, { run: Run; page?: string }> = {
  create: { run: "create" },
  workflow: { run: "workflow" },
  resume: { run: "resume" },
  rename: { run: "rename" },
  new: { run: "new" },
  artifacts: { run: "page", page: "artifacts" },
  memory: { run: "page", page: "memory" },
  inbox: { run: "page", page: "inbox" },
  deployments: { run: "page", page: "deployments" },
  changes: { run: "code" },
  storage: { run: "prompt" },
};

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
    const how = shared[c.name];
    if (!how) return [];
    const prompt = "prompt" in c ? c.prompt : undefined;
    return [{ name: c.name, label: c.label, description: c.description, ...how, prompt }];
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
