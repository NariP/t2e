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
import { ExternalLink, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ChatLink } from "./chat-link";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Input, Textarea } from "./ui/input";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import "./journal-panel.css";
import { mutateRecord, readRecords, watchRecords } from "@/lib/records";
import { currentOrgScope, useWorkspaceProjects } from "@/lib/use-workspace";
import { JournalCalendar } from "./journal-calendar";
import { Select } from "./ui/select";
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
  const { projects } = useWorkspaceProjects("all");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState<Entry | null>(null);
  const [original, setOriginal] = useState<Entry | null>(null);
  const [completing, setCompleting] = useState<{ entry: Entry; evidence: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Entry | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState(initialDate || day());
  const [view, setView] = useState("all");
  const [tag, setTag] = useState(initialTag);
  const [period, setPeriod] = useState<JournalPeriod>(initialPeriod);
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      void readRecords<Entry[]>("journal", [])
        .then((v) => {
          if (alive) {
            setEntries(v);
            setReady(true);
          }
        })
        .catch((e) => {
          if (alive) setError(errorMessage(e, "일지를 불러오지 못했어요."));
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
    const t = setTimeout(() => setRemoved(null), 8000);
    return () => clearTimeout(t);
  }, [removed]);
  async function persist(value: Entry | null, expected: Entry | null) {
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
        setError(errorMessage(e, "일지를 저장하지 못했어요."));
        setEntries(await readRecords<Entry[]>("journal", []));
      },
      () => {
        setBusy(false);
      },
    );
  }
  const draftOrg =
    tag !== ALL
      ? tag
      : projects.find((p) => p.id === projectId)?.org || (org === ALL ? SHARED : org);
  const draftProject = projects.find((p) => p.id === projectId)?.org === draftOrg ? projectId : "";
  function create(kind: Entry["kind"]) {
    setOriginal(null);
    setDraft({
      id: crypto.randomUUID(),
      org: draftOrg,
      projectId: draftProject,
      date,
      kind,
      title: "",
      content: "",
      done: false,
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
      title: `${range.start}${range.start !== range.end ? ` ~ ${range.end}` : ""} 작업 일지`,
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
          .join("\n\n") || "이 기간에 한 일을 적어 주세요.",
      done: false,
    });
  }
  const range = periodRange(date, period);
  const visible = entries.filter(
    (e) =>
      (tag === "all" || e.org === tag) &&
      inPeriod(e, range) &&
      (!kind || e.kind === kind) &&
      (!compact || e.kind === "todo") &&
      (view === "all" || e.kind === view),
  );
  const statuses: { value: TodoStatus; label: string }[] = [
    { value: "todo", label: "할 일" },
    { value: "in-progress", label: "진행 중" },
    { value: "waiting", label: "대기" },
    { value: "done", label: "완료" },
  ];
  const completionForm = (e: Entry) =>
    completing?.entry.id === e.id && (
      <form
        className="journal-complete-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          void persist(setTodoStatus(e, "done", undefined, completing.evidence), e);
        }}
      >
        <Input
          aria-label="완료 근거"
          maxLength={4000}
          placeholder="완료 근거 (예: PR #12, 배포 확인)"
          value={completing.evidence}
          onChange={(ev) =>
            setCompleting((old) => (old ? { ...old, evidence: ev.target.value } : old))
          }
        />
        <Button type="submit" size="sm" disabled={busy}>
          완료 확인
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setCompleting(null)}>
          취소
        </Button>
      </form>
    );
  function renderEntry(e: Entry) {
    if (presentation === "brief") {
      const body =
        e.content && (e.sourceUrl ? e.content.replace(`\n\n원문: ${e.sourceUrl}`, "") : e.content);
      return (
        <article className="journal-brief-entry" key={e.id}>
          <div className="journal-entry-meta">
            <span className="journal-tag">{tagLabel(e.org)}</span>
            <time>{e.date}</time>
            {e.tentative && <span>미정</span>}
            {!readOnly && (
              <Button
                variant="ghost"
                size="icon"
                className="journal-brief-remove"
                disabled={busy}
                aria-label={`${e.title} 지우기`}
                title="지우기"
                onClick={() => {
                  void persist(null, e).then(() => setRemoved(e));
                }}
              >
                <X size={15} />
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
                {e.done ? "완료 취소" : "완료했어요"}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                openCapture({ view: e.kind === "todo" ? "todo" : "recent", id: e.id, readOnly })
              }
            >
              상세 보기
            </Button>
            {e.sourceUrl && (
              <ChatLink org={e.org} href={e.sourceUrl}>
                <span className="journal-brief-source" aria-label="원문 열기" title="원문 열기">
                  <ExternalLink size={15} />
                </span>
              </ChatLink>
            )}
          </div>
          {completionForm(e)}
        </article>
      );
    }
    return (
      <article className="journal-entry" key={e.id}>
        <div className="journal-entry-meta">
          <span className="journal-tag">{tagLabel(e.org)}</span>
          <span>{e.date}</span>
          {e.sourceUrl && (
            <ChatLink org={e.org} href={e.sourceUrl}>
              <span aria-label="원문 열기" title="원문 열기">
                <ExternalLink size={14} />
              </span>
            </ChatLink>
          )}
        </div>
        <strong style={{ textDecoration: e.done ? "line-through" : undefined }}>{e.title}</strong>
        {e.tentative && <small>미정</small>}
        {e.content && (
          <p>{e.sourceUrl ? e.content.replace(`\n\n원문: ${e.sourceUrl}`, "") : e.content}</p>
        )}
        {e.projectId && (
          <small>{projects.find((p) => p.id === e.projectId)?.name || "연결된 프로젝트"}</small>
        )}
        {e.done && e.completion && (
          <details>
            <summary>완료 근거</summary>
            <p>{e.completion.evidence}</p>
          </details>
        )}
        {e.kind === "todo" && (
          <Select
            label={`${e.title} 상태`}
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
                수정
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeleting(e.id)}>
                삭제
              </Button>
            </>
          )}
        </div>
        {deleting === e.id && (
          <div role="alert">
            <span>이 기록을 삭제할까요?</span>
            <Button variant="outline" disabled={busy} onClick={() => void persist(null, e)}>
              삭제 확인
            </Button>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              취소
            </Button>
          </div>
        )}
      </article>
    );
  }
  return (
    <div
      className={`journal-workspace ${presentation === "brief" ? "journal-brief" : ""} ${embedded ? "journal-embedded" : compact ? "today-todos" : "tool-pane journal-page"}`}
    >
      <div className="tool-controls">
        <h2>
          {presentation === "brief"
            ? `${period === "day" ? "오늘" : period === "week" ? "주간" : "월간"} 할 일`
            : readOnly
              ? "일지·투두"
              : compact
                ? "오늘 할 일"
                : kind === "todo"
                  ? "할 일"
                  : "일지·투두"}
        </h2>
        {!readOnly && !embedded && (
          <>
            <Button variant="outline" disabled={!ready || busy} onClick={() => create("todo")}>
              할 일 추가
            </Button>
            {!compact && kind !== "todo" && (
              <>
                <Button
                  variant="outline"
                  disabled={!ready || busy}
                  onClick={() => create("journal")}
                >
                  일지 작성
                </Button>
                <Button variant="ghost" disabled={!ready || busy} onClick={summarize}>
                  작업 기록으로 초안
                </Button>
              </>
            )}
          </>
        )}
      </div>
      {presentation !== "brief" && (
        <Button variant="ghost" onClick={() => openCapture({ view: "memo", readOnly, tag })}>
          메모·알림 보기
        </Button>
      )}
      {presentation === "brief" ? (
        <p className="journal-range">
          {range.start}
          {range.start !== range.end ? ` — ${range.end}` : ""}
        </p>
      ) : (
        <p className="journal-live-note">
          채팅·사이드패널과 연결된 최신 기록 · 이전의 미완료 할 일도 함께 표시해요.
        </p>
      )}
      {!compact && presentation !== "brief" && (
        <>
          <Tabs value={period} onValueChange={(value) => setPeriod(value as JournalPeriod)}>
            <TabsList aria-label="기록 기간">
              <TabsTrigger value="day">일간</TabsTrigger>
              <TabsTrigger value="week">주간</TabsTrigger>
              <TabsTrigger value="month">월간</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="tool-controls journal-filters">
            <DatePicker
              label="일지 날짜"
              value={date}
              onChange={(value) => {
                setDate(value);
                setDraft(null);
              }}
            />
            <Select
              label="계정 태그 필터"
              value={tag}
              onValueChange={setTag}
              options={SCOPES.map((value) => ({
                value,
                label: value === ALL ? "모든 태그" : tagLabel(value),
              }))}
            />
            {kind !== "todo" && (
              <Select
                label="기록 종류"
                value={view}
                onValueChange={setView}
                options={[
                  { value: "all", label: "전체 기록" },
                  { value: "todo", label: "할 일" },
                  { value: "journal", label: "일지" },
                ]}
              />
            )}
          </div>
          <p className="journal-range">
            {range.start}
            {range.start !== range.end ? ` — ${range.end}` : ""}
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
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
            aria-label="기록 제목"
            required
            maxLength={200}
            value={draft.title}
            placeholder="제목"
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <Select
            label="계정 태그"
            value={draft.org}
            onValueChange={(org) => setDraft({ ...draft, org, projectId: "" })}
            options={[SHARED, ...ORGS.map((o) => o.id)].map((value) => ({
              value,
              label: tagLabel(value),
            }))}
          />
          <Select
            label="기록 프로젝트"
            value={draft.projectId}
            onValueChange={(projectId) => setDraft({ ...draft, projectId })}
            options={[
              { value: "", label: "프로젝트 없음" },
              ...projects
                .filter((p) => p.org === draft.org || isShared(p.org))
                .map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
          <Textarea
            aria-label="기록 내용"
            maxLength={50000}
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          />
          {draft.kind === "todo" && draft.done && (
            <Input
              aria-label="완료 근거"
              maxLength={4000}
              placeholder="완료 근거"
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
            <Button disabled={busy || !draft.title.trim()}>저장</Button>
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              취소
            </Button>
          </div>
        </form>
      )}
      {presentation === "brief" && removed && (
        <output data-block="div" className="journal-brief-confirm">
          <span>"{removed.title}" 지웠어요.</span>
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
            되돌리기
          </Button>
        </output>
      )}
      {!ready ? (
        <output>기록을 불러오는 중…</output>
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
                    {!rows.length && <p className="journal-empty">{status.label} 항목이 없어요.</p>}
                  </section>
                );
              })}
            </div>
          )}
          {visible.some((e) => e.kind === "journal") && (
            <section className="journal-notes">
              <h3>일지</h3>
              {visible
                .filter((e) => e.kind === "journal")
                .sort((a, b) => b.date.localeCompare(a.date))
                .map(renderEntry)}
            </section>
          )}
        </>
      )}
      {ready && !visible.length && !draft && <p className="muted">아직 기록이 없어요.</p>}
    </div>
  );
}
