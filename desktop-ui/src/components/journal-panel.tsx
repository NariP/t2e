import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { openCapture } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import {
  type JournalEntry as Entry,
  type JournalPeriod,
  type TodoStatus,
  dateKey as day,
  inPeriod,
  periodRange,
  setTodoStatus,
  todoStatus,
} from "@/lib/journal-view";
import { ALL, ORGS, SCOPES, SHARED, isShared, tagLabel } from "@/lib/orgs";
import { mutateRecord, readRecords, watchRecords } from "@/lib/records";
import { signals } from "@/lib/signals";
import { currentOrgScope, useWorkspaceProjects } from "@/lib/use-workspace";
import { ExternalLink, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ChatLink } from "./chat-link";
import { JournalCalendar } from "./journal-calendar";
import {
  type MemoryNamespace,
  type MemoryScopeKind,
  draftScope,
  emptyColumn,
  journalLayout,
  journalTitle,
  namespaceFilterOptions,
  namespaceLabels,
  namespaceOptions,
  recordKindOptions,
  scopeFilterOptions,
  scopeLabels,
  scopeOptions,
  todoStatusOptions,
} from "./journal-policy";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import "./journal-panel.css";
export type { MemoryNamespace, MemoryScopeKind } from "./journal-policy";
export type ScopedJournalEntry = Entry & {
  scopeKind?: MemoryScopeKind;
  namespace?: MemoryNamespace;
  sourceRef?: string;
};
const NAMESPACE_TONES: Record<MemoryNamespace, StatusTone> = {
  fact: "neutral",
  preference: "info",
  do_not: "error",
};

export function resolveEntryScopeKind(entry: ScopedJournalEntry): MemoryScopeKind {
  if (
    entry.scopeKind === "personal" ||
    entry.scopeKind === "org" ||
    entry.scopeKind === "project" ||
    entry.scopeKind === "person"
  ) {
    return entry.scopeKind;
  }
  if (entry.projectId) return "project";
  if (entry.org === "personal") return "personal";
  return "org";
}

export function resolveEntryNamespace(entry: ScopedJournalEntry): MemoryNamespace {
  if (
    entry.namespace === "fact" ||
    entry.namespace === "preference" ||
    entry.namespace === "do_not"
  ) {
    return entry.namespace;
  }
  return "fact";
}

export function resolveEntrySourceRef(entry: ScopedJournalEntry): string {
  const direct = entry.sourceRef?.trim();
  if (direct) return direct;
  if (entry.source?.messageId) return `msg:#${entry.source.messageId}`;
  const url = entry.sourceUrl?.trim();
  if (url) return url;
  return "";
}

export function filterEntriesByMemoryScope(
  entries: ScopedJournalEntry[],
  scopeKind: "all" | MemoryScopeKind,
  namespace: "all" | MemoryNamespace,
): ScopedJournalEntry[] {
  return entries.filter(
    (entry) =>
      (scopeKind === "all" || resolveEntryScopeKind(entry) === scopeKind) &&
      (namespace === "all" || resolveEntryNamespace(entry) === namespace),
  );
}

export function JournalPanel({
  org,
  compact = false,
  readOnly = false,
  projectId = "",
  kind,
  initialPeriod = "day",
  initialDate,
  initialTag = "all",
  embedded = false,
  presentation = "board",
}: {
  org: string;
  compact?: boolean;
  readOnly?: boolean;
  projectId?: string;
  kind?: "todo";
  initialPeriod?: JournalPeriod;
  initialDate?: string;
  initialTag?: string;
  embedded?: boolean;
  presentation?: "board" | "brief";
}) {
  const t = useText();
  const { projects } = useWorkspaceProjects("all");
  const [entries, setEntries] = useState<ScopedJournalEntry[]>([]);
  const [draft, setDraft] = useState<ScopedJournalEntry | null>(null);
  const [original, setOriginal] = useState<ScopedJournalEntry | null>(null);
  const [completing, setCompleting] = useState<{
    entry: ScopedJournalEntry;
    evidence: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ScopedJournalEntry | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState(initialDate || day());
  const [view, setView] = useState("all");
  const [tag, setTag] = useState(initialTag);
  const [scopeKind, setScopeKind] = useState<"all" | MemoryScopeKind>("all");
  const [namespace, setNamespace] = useState<"all" | MemoryNamespace>("all");
  const [period, setPeriod] = useState<JournalPeriod>(initialPeriod);
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      void readRecords<ScopedJournalEntry[]>("journal", [])
        .then((v) => {
          if (alive) {
            setEntries(v);
            setReady(true);
          }
        })
        .catch((e) => {
          if (alive)
            setError(
              errorMessage(e, {
                en: "Could not load the journal.",
                ko: "일지를 불러오지 못했어요.",
              }),
            );
        });
    refresh();
    const unwatch = watchRecords("journal", refresh);
    return () => {
      alive = false;
      unwatch();
    };
  }, []);
  const [shownOrg, setShownOrg] = useState(org);
  if (shownOrg !== org) {
    setShownOrg(org);
    setDraft(null);
    setOriginal(null);
    setCompleting(null);
    setDeleting(null);
  }
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), 8000);
    return () => clearTimeout(timer);
  }, [removed]);
  async function persist(value: ScopedJournalEntry | null, expected: ScopedJournalEntry | null) {
    const id = value?.id || expected?.id;
    if (!id) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setEntries(await mutateRecord("journal", id, value, expected));
        setDraft(null);
        setOriginal(null);
        setCompleting(null);
        setDeleting(null);
      },
      async (e) => {
        setError(
          errorMessage(e, { en: "Could not save the journal.", ko: "일지를 저장하지 못했어요." }),
        );
        setEntries(await readRecords<ScopedJournalEntry[]>("journal", []));
      },
      () => {
        setBusy(false);
      },
    );
  }
  const projectOrg = projects.find((p) => p.id === projectId)?.org;
  const defaultOrg = org === ALL ? SHARED : org;
  const draftOrg = tag !== ALL ? tag : projectOrg || defaultOrg;
  const draftProject = projectOrg === draftOrg ? projectId : "";
  const draftScopeKind = draftScope(draftProject, draftOrg);
  function create(nextKind: Entry["kind"]) {
    setOriginal(null);
    setDraft({
      id: crypto.randomUUID(),
      org: draftOrg,
      projectId: draftProject,
      date,
      kind: nextKind,
      title: "",
      content: "",
      done: false,
      scopeKind: draftScopeKind,
      namespace: "fact",
    });
  }
  function summarize() {
    const summaryTag = tag === "all" ? org : tag;
    const rows = currentOrgScope("all").sessions.filter(
      (s) =>
        (!draftProject || s.projectId === draftProject) &&
        (summaryTag === "all" || projects.find((p) => p.id === s.projectId)?.org === summaryTag) &&
        day(new Date(s.updatedAt)) >= range.start &&
        day(new Date(s.updatedAt)) <= range.end,
    );
    setOriginal(null);
    setDraft({
      id: crypto.randomUUID(),
      org: draftOrg,
      projectId: draftProject,
      date,
      kind: "journal",
      title: t("{range} work journal", "{range} 작업 일지", {
        range: range.start !== range.end ? `${range.start} ~ ${range.end}` : range.start,
      }),
      content:
        rows
          .map(
            (s) =>
              `- ${s.title} (${s.status})\n${
                s.messages
                  .filter((m) => m.role === "assistant")
                  .at(-1)
                  ?.text.slice(0, 1500) || ""
              }`,
          )
          .join("\n\n") ||
        t("Write down what you did in this period.", "이 기간에 한 일을 적어 주세요."),
      done: false,
      scopeKind: draftScopeKind,
      namespace: "fact",
    });
  }
  const range = periodRange(date, period);
  function isVisibleEntry(entry: ScopedJournalEntry) {
    const matchesTag = tag === "all" || entry.org === tag;
    const matchesKind = (!kind || entry.kind === kind) && (!compact || entry.kind === "todo");
    const matchesView = view === "all" || entry.kind === view;
    return matchesTag && inPeriod(entry, range) && matchesKind && matchesView;
  }
  const visible = filterEntriesByMemoryScope(entries, scopeKind, namespace).filter(isVisibleEntry);
  const statuses = todoStatusOptions(t);
  const SCOPE_LABELS = scopeLabels(t);
  const NAMESPACE_LABELS = namespaceLabels(t);
  const completionForm = (e: ScopedJournalEntry) =>
    completing?.entry.id === e.id && (
      <form
        className="journal-complete-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          void persist(setTodoStatus(e, "done", undefined, completing.evidence), e);
        }}
      >
        <Input
          aria-label={t("Completion evidence", "완료 근거")}
          maxLength={4000}
          placeholder={t(
            "Completion evidence (e.g. PR #12, deploy checked)",
            "완료 근거 (예: PR #12, 배포 확인)",
          )}
          value={completing.evidence}
          onChange={(ev) =>
            setCompleting((old) => (old ? { ...old, evidence: ev.target.value } : old))
          }
        />
        <Button type="submit" size="sm" disabled={busy}>
          {t("Confirm done", "완료 확인")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setCompleting(null)}>
          {t("Cancel", "취소")}
        </Button>
      </form>
    );

  function openSourceReference(e: ScopedJournalEntry, sourceRef: string) {
    signals.captureSource.send({ org: e.org, sourceRef, source: e.source });
    openCapture({ view: e.kind === "todo" ? "todo" : "recent", id: e.id, readOnly });
  }

  function renderSourceControl(e: ScopedJournalEntry, compactLink = false) {
    const sourceRef = resolveEntrySourceRef(e);
    if (!sourceRef) return null;
    if (/^https?:\/\//i.test(sourceRef)) {
      return (
        <ChatLink org={e.org} href={sourceRef}>
          <span
            className={compactLink ? "journal-brief-source" : "journal-source-ref"}
            data-icon-button={compactLink ? "small" : undefined}
            aria-label={t("Open the original", "원문 열기")}
            title={sourceRef}
          >
            <ExternalLink size={14} />
          </span>
        </ChatLink>
      );
    }
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="journal-source-ref"
        aria-label={t("Go to source {source}", "출처 이동 {source}", { source: sourceRef })}
        title={t("Go to the original source ({source})", "원문 출처로 이동 ({source})", {
          source: sourceRef,
        })}
        onClick={() => openSourceReference(e, sourceRef)}
      >
        {sourceRef}
      </Button>
    );
  }

  function renderEntry(e: ScopedJournalEntry) {
    const entryScope = resolveEntryScopeKind(e);
    const entryNamespace = resolveEntryNamespace(e);
    if (presentation === "brief") {
      const body =
        e.content && (e.sourceUrl ? e.content.replace(`\n\n원문: ${e.sourceUrl}`, "") : e.content);
      return (
        <article className="journal-brief-entry" key={e.id}>
          <div className="journal-entry-meta">
            <span className="journal-tag">{tagLabel(e.org)}</span>
            <StatusBadge tone="neutral">{SCOPE_LABELS[entryScope]}</StatusBadge>
            <StatusBadge tone={NAMESPACE_TONES[entryNamespace]}>
              {NAMESPACE_LABELS[entryNamespace]}
            </StatusBadge>
            <time>{e.date}</time>
            {e.tentative && <span>{t("Undecided", "미정")}</span>}
            {!readOnly && (
              <Button
                variant="destructive"
                size="icon"
                className="journal-brief-remove"
                disabled={busy}
                aria-label={t("Remove {title}", "{title} 지우기", { title: e.title })}
                title={t("Remove", "지우기")}
                onClick={() => {
                  void persist(null, e).then(() => setRemoved(e));
                }}
              >
                <X />
              </Button>
            )}
          </div>
          <strong>{e.title}</strong>
          {body && (
            <p>
              {body.slice(0, 240)}
              {body.length > 240 ? "…" : ""}
            </p>
          )}
          <div className="journal-brief-actions">
            {!readOnly && e.kind === "todo" && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (e.done) void persist(setTodoStatus(e, "todo"), e);
                  else setCompleting({ entry: e, evidence: e.completion?.evidence ?? "" });
                }}
              >
                {e.done ? t("Undo done", "완료 취소") : t("Mark done", "완료했어요")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                openCapture({ view: e.kind === "todo" ? "todo" : "recent", id: e.id, readOnly })
              }
            >
              {t("View details", "상세 보기")}
            </Button>
            {renderSourceControl(e, true)}
          </div>
          {completionForm(e)}
        </article>
      );
    }
    return (
      <article className="journal-entry" key={e.id}>
        <div className="journal-entry-meta">
          <span className="journal-tag">{tagLabel(e.org)}</span>
          <StatusBadge tone="neutral">{SCOPE_LABELS[entryScope]}</StatusBadge>
          <StatusBadge tone={NAMESPACE_TONES[entryNamespace]}>
            {NAMESPACE_LABELS[entryNamespace]}
          </StatusBadge>
          <span>{e.date}</span>
          {renderSourceControl(e)}
        </div>
        <strong style={{ textDecoration: e.done ? "line-through" : undefined }}>{e.title}</strong>
        {e.tentative && <small>{t("Undecided", "미정")}</small>}
        {e.content && (
          <p>{e.sourceUrl ? e.content.replace(`\n\n원문: ${e.sourceUrl}`, "") : e.content}</p>
        )}
        {e.projectId && (
          <small>
            {projects.find((p) => p.id === e.projectId)?.name ||
              t("Linked project", "연결된 프로젝트")}
          </small>
        )}
        {e.done && e.completion && (
          <details>
            <summary>{t("Completion evidence", "완료 근거")}</summary>
            <p>{e.completion.evidence}</p>
          </details>
        )}
        {e.kind === "todo" && (
          <Select
            label={t("{title} status", "{title} 상태", { title: e.title })}
            value={completing?.entry.id === e.id ? "done" : todoStatus(e)}
            disabled={busy || readOnly}
            onValueChange={(status) => {
              if (status === "done" && !e.done) {
                setCompleting({ entry: e, evidence: e.completion?.evidence ?? "" });
                return;
              }
              void persist(setTodoStatus(e, status as TodoStatus), e);
            }}
            options={statuses}
          />
        )}
        {completionForm(e)}
        <div className="journal-entry-actions">
          {!readOnly && (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setOriginal(e);
                  setDraft(e);
                }}
              >
                {t("Edit", "수정")}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeleting(e.id)}>
                {t("Delete", "삭제")}
              </Button>
            </>
          )}
        </div>
        {deleting === e.id && (
          <div role="alert">
            <span>{t("Delete this record?", "이 기록을 삭제할까요?")}</span>
            <Button variant="outline" disabled={busy} onClick={() => void persist(null, e)}>
              {t("Confirm delete", "삭제 확인")}
            </Button>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("Cancel", "취소")}
            </Button>
          </div>
        )}
      </article>
    );
  }
  const isBrief = presentation === "brief";
  const title = journalTitle(t, {
    brief: isBrief,
    period,
    readOnly,
    compact,
    todoOnly: kind === "todo",
  });
  const layout = journalLayout(embedded, compact);
  return (
    <div className={`journal-workspace ${isBrief ? "journal-brief" : ""} ${layout}`}>
      <div className="tool-controls">
        <h2>{title}</h2>
        {!readOnly && !embedded && (
          <>
            <Button variant="outline" disabled={!ready || busy} onClick={() => create("todo")}>
              {t("Add to-do", "할 일 추가")}
            </Button>
            {!compact && kind !== "todo" && (
              <>
                <Button
                  variant="outline"
                  disabled={!ready || busy}
                  onClick={() => create("journal")}
                >
                  {t("Write journal", "일지 작성")}
                </Button>
                <Button variant="ghost" disabled={!ready || busy} onClick={summarize}>
                  {t("Draft from work history", "작업 기록으로 초안")}
                </Button>
              </>
            )}
          </>
        )}
      </div>
      {presentation !== "brief" && (
        <Button variant="ghost" onClick={() => openCapture({ view: "memo", readOnly, tag })}>
          {t("View memos & notifications", "메모·알림 보기")}
        </Button>
      )}
      {presentation === "brief" ? (
        <p className="journal-range">
          {range.start}
          {range.start !== range.end ? ` — ${range.end}` : ""}
        </p>
      ) : (
        <p className="journal-live-note">
          {t(
            "Latest records linked to chats and the side panel · Earlier unfinished to-dos show here too.",
            "채팅·사이드패널과 연결된 최신 기록 · 이전의 미완료 할 일도 함께 표시해요.",
          )}
        </p>
      )}
      {!compact && presentation !== "brief" && (
        <>
          <Tabs value={period} onValueChange={(value) => setPeriod(value as JournalPeriod)}>
            <TabsList aria-label={t("Record period", "기록 기간")}>
              <TabsTrigger value="day">{t("Daily", "일간")}</TabsTrigger>
              <TabsTrigger value="week">{t("Weekly", "주간")}</TabsTrigger>
              <TabsTrigger value="month">{t("Monthly", "월간")}</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="tool-controls journal-filters">
            <DatePicker
              label={t("Journal date", "일지 날짜")}
              value={date}
              onChange={(value) => {
                setDate(value);
                setDraft(null);
              }}
            />
            <Select
              label={t("Account tag filter", "계정 태그 필터")}
              value={tag}
              onValueChange={setTag}
              options={SCOPES.map((value) => ({
                value,
                label: value === ALL ? t("All tags", "모든 태그") : tagLabel(value),
              }))}
            />
            {kind !== "todo" && (
              <Select
                label={t("Record kind", "기록 종류")}
                value={view}
                onValueChange={setView}
                options={recordKindOptions(t)}
              />
            )}
            <Select
              label={t("Memory scope", "기억 범위")}
              value={scopeKind}
              onValueChange={(v) => setScopeKind(v as "all" | MemoryScopeKind)}
              options={scopeFilterOptions(t)}
            />
            <Select
              label={t("Memory kind", "기억 분류")}
              value={namespace}
              onValueChange={(v) => setNamespace(v as "all" | MemoryNamespace)}
              options={namespaceFilterOptions(t)}
            />
          </div>
          <p className="journal-range">
            {range.start}
            {range.start !== range.end ? ` — ${range.end}` : ""}
          </p>
        </>
      )}
      <ErrorLine>{error}</ErrorLine>
      {view === "all" && <JournalCalendar tag={tag} range={range} />}
      {draft && (
        <form
          className="tool-pane"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.title.trim()) void persist({ ...draft, title: draft.title.trim() }, original);
          }}
        >
          <Input
            aria-label={t("Record title", "기록 제목")}
            required
            maxLength={200}
            value={draft.title}
            placeholder={t("Title", "제목")}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <Select
            label={t("Account tag", "계정 태그")}
            value={draft.org}
            onValueChange={(nextOrg) => setDraft({ ...draft, org: nextOrg, projectId: "" })}
            options={[SHARED, ...ORGS.map((o) => o.id)].map((value) => ({
              value,
              label: tagLabel(value),
            }))}
          />
          <Select
            label={t("Record project", "기록 프로젝트")}
            value={draft.projectId}
            onValueChange={(nextProjectId) => setDraft({ ...draft, projectId: nextProjectId })}
            options={[
              { value: "", label: t("No project", "프로젝트 없음") },
              ...projects
                .filter((p) => p.org === draft.org || isShared(p.org))
                .map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
          <Select
            label={t("Set memory scope", "기억 범위 지정")}
            value={resolveEntryScopeKind(draft)}
            onValueChange={(value) => setDraft({ ...draft, scopeKind: value as MemoryScopeKind })}
            options={scopeOptions(t)}
          />
          <Select
            label={t("Set memory kind", "기억 분류 지정")}
            value={resolveEntryNamespace(draft)}
            onValueChange={(value) => setDraft({ ...draft, namespace: value as MemoryNamespace })}
            options={namespaceOptions(t)}
          />
          <Textarea
            aria-label={t("Record content", "기록 내용")}
            maxLength={50000}
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          />
          {draft.kind === "todo" && draft.done && (
            <Input
              aria-label={t("Completion evidence", "완료 근거")}
              maxLength={4000}
              placeholder={t("Completion evidence", "완료 근거")}
              value={draft.completion?.evidence ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  completion: e.target.value.trim()
                    ? {
                        evidence: e.target.value,
                        at: draft.completion?.at || draft.completedAt || new Date().toISOString(),
                      }
                    : undefined,
                })
              }
            />
          )}
          <div className="tool-controls">
            <Button disabled={busy || !draft.title.trim()}>{t("Save", "저장")}</Button>
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              {t("Cancel", "취소")}
            </Button>
          </div>
        </form>
      )}
      {presentation === "brief" && removed && (
        <output data-block="div" className="journal-brief-confirm">
          <span>{t('Removed "{title}".', '"{title}" 지웠어요.', { title: removed.title })}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              const e = removed;
              setRemoved(null);
              void persist(e, null);
            }}
          >
            {t("Undo", "되돌리기")}
          </Button>
        </output>
      )}
      {!ready ? (
        <output>{t("Loading records…", "기록을 불러오는 중…")}</output>
      ) : (
        <>
          {view !== "journal" && (
            <div className={presentation === "brief" ? "journal-brief-sections" : "journal-board"}>
              {statuses.map((status) => {
                const rows = visible
                  .filter((e) => e.kind === "todo" && todoStatus(e) === status.value)
                  .sort((a, b) =>
                    presentation === "brief" && status.value !== "done"
                      ? a.date.localeCompare(b.date)
                      : b.date.localeCompare(a.date),
                  );
                if (presentation === "brief" && !rows.length) return null;
                return (
                  <section
                    className={
                      presentation === "brief" ? "journal-brief-section" : "journal-column"
                    }
                    key={status.value}
                  >
                    <h3>
                      {status.label}
                      <span>{rows.length}</span>
                    </h3>
                    {rows.map(renderEntry)}
                    {!rows.length && (
                      <p className="journal-empty">{emptyColumn(t, status.value)}</p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          {visible.some((e) => e.kind === "journal") && (
            <section className="journal-notes">
              <h3>{t("Journal", "일지")}</h3>
              {visible
                .filter((e) => e.kind === "journal")
                .sort((a, b) => b.date.localeCompare(a.date))
                .map(renderEntry)}
            </section>
          )}
        </>
      )}
      {ready && !visible.length && !draft && (
        <p className="muted">{t("No records yet.", "아직 기록이 없어요.")}</p>
      )}
    </div>
  );
}
