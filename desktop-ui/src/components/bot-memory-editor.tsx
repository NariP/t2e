import { useText } from "@/features/organizations/language";
import {
  type BotLesson,
  type BotMemoryDraft,
  type BotMemoryTab,
  type BotMemoryTextSlot,
  type BotMemoryView,
  type BotOpenThread,
  draftFromView,
  lessonSourceLabel,
  lineChars,
  memoryTabs,
  openThreadLabel,
  sectionsInput,
} from "@/lib/bot-memory";
import { formatDate, formatNumber } from "@/lib/format";
import { call } from "@/lib/workspace";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { BotMemoryReset } from "./bot-memory-reset";
import { BotWorkLog } from "./bot-work-log";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { Textarea } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

export function useBotMemory(botId: string, revision: number) {
  const [view, setView] = useState<BotMemoryView | null>(null);
  const [draft, setDraft] = useState<BotMemoryDraft | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [reloadTick, setReloadTick] = useState(0);
  useEffect(() => {
    let live = true;
    void call("bot_control", {
      projectId: "",
      operation: "memory",
      input: { id: botId, revision: revision + reloadTick },
    })
      .then((next) => {
        if (!live) return;
        setView(next);
        setDraft(draftFromView(next));
      })
      .catch((reason: unknown) => {
        if (live) setFailure(reason);
      });
    return () => {
      live = false;
    };
  }, [botId, revision, reloadTick]);
  const overLimit = !!draft && lineChars(draft) > (view?.limits.lineChars ?? 8000);
  const patch = draft ? { memorySections: sectionsInput(draft) } : {};
  const reload = () => setReloadTick((n) => n + 1);
  return { botId, view, draft, setDraft, failure, overLimit, patch, reload };
}

function LessonList({
  lessons,
  disabled,
  onRemove,
}: {
  lessons: BotLesson[];
  disabled: boolean;
  onRemove: (key: string) => void;
}) {
  const t = useText();
  if (!lessons.length)
    return (
      <p className="text-sm text-muted-foreground">
        {t("No lessons yet.", "아직 배운 점이 없어요.")}
      </p>
    );
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {lessons.map((lesson) => (
        <li key={lesson.key} className="flex items-start gap-2">
          <span className="flex-1">{lesson.text}</span>
          <small className="shrink-0 text-muted-foreground">
            {lessonSourceLabel(t, lesson.origin)} · {formatDate(lesson.updatedAt * 1000)}
          </small>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("Remove lesson: {text}", "배운 점 지우기: {text}", { text: lesson.text })}
            disabled={disabled}
            onClick={() => onRemove(lesson.key)}
          >
            <X />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function OpenThreadList({ items }: { items: BotOpenThread[] }) {
  const t = useText();
  if (!items.length)
    return (
      <p className="text-sm text-muted-foreground">
        {t("Nothing left to do.", "남은 일이 없어요.")}
      </p>
    );
  return (
    <ul className="flex flex-col gap-1.5 text-sm" aria-label={t("Remaining work", "남아 있는 일")}>
      {items.map((item) => (
        <li key={`${item.kind}-${item.id}`} className="flex flex-col">
          <span>{item.title}</span>
          <small className="text-muted-foreground">
            {openThreadLabel(t, item.kind)}
            {item.detail ? ` · ${item.detail}` : ""}
          </small>
        </li>
      ))}
    </ul>
  );
}

type PanelProps = {
  botId: string;
  tab: BotMemoryTab;
  label: string;
  view: BotMemoryView;
  draft: BotMemoryDraft;
  disabled: boolean;
  onDraft: (next: BotMemoryDraft) => void;
};

function MemoryPanel({ botId, tab, label, view, draft, disabled, onDraft }: PanelProps) {
  const t = useText();
  if (tab === "openThreads") return <OpenThreadList items={view.openThreads} />;
  if (tab === "workLog") return <BotWorkLog botId={botId} />;
  if (tab === "lessons") {
    const kept = view.sections.lessons.filter((lesson) => draft.lessonKeys.includes(lesson.key));
    return (
      <LessonList
        lessons={kept}
        disabled={disabled}
        onRemove={(key) =>
          onDraft({ ...draft, lessonKeys: draft.lessonKeys.filter((k) => k !== key) })
        }
      />
    );
  }
  const slot: BotMemoryTextSlot = tab;
  return (
    <Textarea
      aria-label={t("{label} memory", "{label} 기억", { label })}
      maxLength={view.limits.lineChars}
      value={draft[slot]}
      disabled={disabled}
      onChange={(e) => onDraft({ ...draft, [slot]: e.target.value })}
    />
  );
}

type BodyProps = {
  botId: string;
  failure?: unknown;
  view: BotMemoryView | null;
  draft: BotMemoryDraft | null;
  tab: BotMemoryTab;
  disabled: boolean;
  onTab: (tab: BotMemoryTab) => void;
  onDraft: (next: BotMemoryDraft) => void;
  reload?: () => void;
};

function MemoryTabs({ botId, failure, view, draft, tab, disabled, onTab, onDraft }: BodyProps) {
  const t = useText();
  if (failure)
    return (
      <ErrorLine
        error={failure}
        failed={{ en: "Could not load the memory.", ko: "기억을 불러오지 못했어요." }}
      />
    );
  if (!view || !draft)
    return (
      <p className="text-sm text-muted-foreground">
        {t("Loading the memory…", "기억을 불러오는 중이에요.")}
      </p>
    );
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(value as BotMemoryTab)}>
      <TabsList aria-label={t("Bot memory sections", "봇 기억 칸")}>
        {memoryTabs(t).map((section) => (
          <TabsTrigger key={section.key} value={section.key}>
            {section.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {memoryTabs(t).map((section) => (
        <TabsContent key={section.key} value={section.key} className="bot-memory-panel">
          <small className="bot-memory-hint">{section.hint}</small>
          <MemoryPanel
            botId={botId}
            tab={section.key}
            label={section.label}
            view={view}
            draft={draft}
            disabled={disabled}
            onDraft={onDraft}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function BotMemoryFields(props: BodyProps & { children?: ReactNode }) {
  const t = useText();
  const used = props.draft ? lineChars(props.draft) : 0;
  const limit = props.view?.limits.lineChars ?? 8000;
  return (
    <fieldset className="bot-memory-fieldset">
      <legend>
        {t("Memory", "기억")}
        <small className={used > limit ? "is-over" : ""}>
          {t("{used} / {limit} characters", "{used} / {limit}자", {
            used: formatNumber(used),
            limit: formatNumber(limit),
          })}
        </small>
      </legend>
      {props.children}
      <BotMemoryReset
        botId={props.botId}
        disabled={props.disabled}
        onReset={() => props.reload?.()}
      />
      <MemoryTabs {...props} />
    </fieldset>
  );
}
