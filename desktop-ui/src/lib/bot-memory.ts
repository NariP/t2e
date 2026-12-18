export type BotLesson = { key: string; text: string; source: string; updatedAt: number };
export type BotMemorySections = {
  soul: string[];
  facts: string[];
  doNot: string[];
  lessons: BotLesson[];
  other: string[];
};
export type BotOpenThread = {
  kind: "task" | "needsInput" | "approval" | "question" | string;
  id: string;
  title: string;
  detail: string;
};
export type BotMemoryView = {
  sections: BotMemorySections;
  openThreads: BotOpenThread[];
  limits: { lineChars: number; lessons: number; lessonChars: number };
};
export type BotMemoryDraft = {
  soul: string;
  facts: string;
  doNot: string;
  other: string;
  lessonKeys: string[];
};
export type BotMemoryTextSlot = "soul" | "facts" | "doNot" | "other";
export type BotMemoryTab = BotMemoryTextSlot | "lessons" | "openThreads" | "workLog";
export type BotLogEntry = {
  key: string;
  title: string;
  date: string;
  source: string;
  tags: string[];
  created: number;
  updated: number;
};
export type BotLogPage = { entries: BotLogEntry[]; nextBefore: string | null };

export const MEMORY_TABS: { key: BotMemoryTab; label: string; hint: string }[] = [
  { key: "soul", label: "SOUL", hint: "봇의 말투, 판단 기준, 일하는 성격을 적어요." },
  { key: "facts", label: "Curated Facts", hint: "봇이 오래 기억해야 할 프로젝트·업무 사실이에요." },
  { key: "doNot", label: "Do-Not Rules", hint: "절대 하지 말아야 할 행동과 경계 규칙을 적어요." },
  {
    key: "lessons",
    label: "Lessons",
    hint: "일하면서 배운 점이에요. 같은 주제는 하나로 덮어써요.",
  },
  {
    key: "openThreads",
    label: "Open Threads",
    hint: "지금 남아 있는 일이에요. 끝나면 저절로 사라져요.",
  },
  { key: "other", label: "기타", hint: "칸을 정하지 않은 예전 기억이에요. 봇이 고칠 때 옮겨요." },
  {
    key: "workLog",
    label: "작업 일지",
    hint: "기억과 따로 두는 작업 기록이에요. 봇이 남기고 여기서는 읽기만 해요.",
  },
];

const LOG_SOURCE_LABEL: Record<string, string> = {
  migration: "예전 기억에서 옮김",
  "": "출처 없음",
};
export const logSourceLabel = (source: string) => LOG_SOURCE_LABEL[source] ?? source;

const OPEN_KIND_LABEL: Record<string, string> = {
  task: "진행 중",
  needsInput: "입력 필요",
  approval: "승인 대기",
  question: "질문 대기",
};
export const openThreadLabel = (kind: string) => OPEN_KIND_LABEL[kind] ?? "대기";

const LESSON_SOURCE_LABEL: Record<string, string> = {
  bot: "봇",
  feedback: "대화 반응",
  user: "직접 씀",
};
export const lessonSourceLabel = (source: string) => LESSON_SOURCE_LABEL[source] ?? source;

const HEADINGS: [BotMemoryTextSlot, string][] = [
  ["soul", "SOUL"],
  ["facts", "Curated Facts"],
  ["doNot", "Do-Not Rules"],
];

export const toLines = (text: string) =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function draftFromView(view: BotMemoryView): BotMemoryDraft {
  const { sections } = view;
  return {
    soul: sections.soul.join("\n"),
    facts: sections.facts.join("\n"),
    doNot: sections.doNot.join("\n"),
    other: sections.other.join("\n"),
    lessonKeys: sections.lessons.map((lesson) => lesson.key),
  };
}

export function sectionsInput(draft: BotMemoryDraft) {
  return {
    soul: toLines(draft.soul),
    facts: toLines(draft.facts),
    doNot: toLines(draft.doNot),
    other: toLines(draft.other),
    lessonKeys: draft.lessonKeys,
  };
}

export function lineChars(draft: BotMemoryDraft): number {
  const parts: string[] = [];
  const other = toLines(draft.other);
  if (other.length) parts.push(other.join("\n"));
  for (const [slot, title] of HEADINGS) {
    const lines = toLines(draft[slot]);
    if (lines.length) parts.push(`## ${title}\n${lines.join("\n")}`);
  }
  return [...parts.join("\n\n")].length;
}
