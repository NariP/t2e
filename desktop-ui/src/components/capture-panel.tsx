import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import {
  type CaptureRequest,
  openCapture,
  openCaptureSource,
  refreshCapture,
  useCaptureRecords,
} from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import {
  type JournalEntry,
  type JournalPeriod,
  type TodoStatus,
  dateKey,
  inPeriod,
  periodRange,
  setTodoStatus,
  todoStatus,
} from "@/lib/journal-view";
import { ALL, ORGS, SHARED, tagLabel } from "@/lib/orgs";
import { mutateRecord } from "@/lib/records";
import { signals } from "@/lib/signals";
import { ArrowLeft, ExternalLink, MessageSquare, Trash2 } from "lucide-react";
import { useState } from "react";
import { ReminderEditor, ReminderList } from "./capture-reminders";
import { ChatLink } from "./chat-link";
import { todoStatusOptions } from "./journal-policy";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { DatePicker } from "./ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import "./capture.css";
import { withKeys } from "@/lib/keys";
const captureTags = (t: Text) =>
  [ALL, SHARED, ...ORGS.map((o) => o.id)].map((value) => ({
    value,
    label: value === ALL ? t("All tags", "모든 태그") : tagLabel(value),
  }));
export function CapturePanelHost() {
  const t = useText();
  const [request, setRequest] = useState<CaptureRequest | null>(null);
  signals.captureOpen.useOn((detail) => setRequest(detail as CaptureRequest));
  return (
    <Dialog
      open={!!request}
      onOpenChange={(open) => {
        if (!open) setRequest(null);
      }}
    >
      <DialogContent className="capture-drawer">
        <DialogHeader>
          <DialogTitle>{t("Organized records", "정리한 기록")}</DialogTitle>
          <DialogDescription>
            {t(
              "Check and edit the items you saved in chats right here.",
              "채팅에서 저장한 항목을 여기서 그대로 확인하고 수정해요.",
            )}
          </DialogDescription>
        </DialogHeader>
        {request && (
          <CapturePanel
            key={`${request.view}:${request.id || ""}:${request.tag || ""}`}
            request={request}
            close={() => setRequest(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
const todoLabel = (t: Text, status: TodoStatus) =>
  todoStatusOptions(t).find((option) => option.value === status)?.label ?? status;
function getTopicOptions(t: Text, entries: JournalEntry[]) {
  return [
    { value: "all", label: t("All topics", "모든 주제") },
    ...Array.from(
      new Set(
        entries
          .filter((e) => e.kind === "memo")
          .map((e) => e.topic)
          .filter((v): v is string => !!v),
      ),
    ).map((value) => ({ value, label: value })),
  ];
}
function CapturePanel({ request, close }: { request: CaptureRequest; close: () => void }) {
  const t = useText();
  const { entries, routines, ready, error } = useCaptureRecords();
  const [view, setView] = useState(request.view);
  const [selected, setSelected] = useState(request.id || "");
  const [tag, setTag] = useState(request.tag || "all");
  const [topic, setTopic] = useState("all");
  const [period, setPeriod] = useState<JournalPeriod | "all">("all");
  const [date, setDate] = useState(dateKey());
  const range = periodRange(date, period === "all" ? "day" : period);
  const item = entries.find((e) => e.id === selected);
  const routine = routines.find((e) => e.id === selected);
  function renderSelection() {
    if (item)
      return <EntryEditor key={item.id} item={item} readOnly={!!request.readOnly} close={close} />;
    if (routine)
      return (
        <ReminderEditor
          key={routine.id}
          item={routine}
          readOnly={!!request.readOnly}
          close={close}
        />
      );
    return ready ? (
      <p>
        {t("The item was deleted or you can't view it.", "항목이 삭제되었거나 조회 권한이 없어요.")}
      </p>
    ) : (
      <p>{t("Loading…", "불러오는 중…")}</p>
    );
  }

  function renderRecords() {
    if (!ready) return <output>{t("Loading records…", "기록을 불러오는 중…")}</output>;
    if (view === "reminders") return <ReminderList routines={routines} onSelect={setSelected} />;
    const isRecent = view === "recent";
    const matchesFilters = (e: JournalEntry) => {
      const matchesTag = tag === "all" || e.org === tag;
      const matchesKind = isRecent || e.kind === view;
      const matchesPeriod = isRecent || period === "all" || inPeriod(e, range);
      const matchesTopic = topic === "all" || e.topic === topic;
      return matchesTag && matchesKind && matchesPeriod && matchesTopic;
    };
    const notes = entries
      .filter(matchesFilters)
      .sort((a, b) => (b.updatedAt || b.date).localeCompare(a.updatedAt || a.date));
    if (!notes.length)
      return <p>{t("Nothing saved in this period.", "이 기간에 저장된 항목이 없어요.")}</p>;
    return notes.map((e) => (
      <Item
        variant="outline"
        className="capture-list-card"
        key={e.id}
        onClick={() => setSelected(e.id)}
      >
        <span className="capture-line">
          <span className="capture-badge">{tagLabel(e.org)}</span>
          {e.topic && <span>{e.topic}</span>}
          {e.tentative && <span>{t("Undecided", "미정")}</span>}
        </span>
        <strong>{e.title}</strong>
        <span>
          {e.date}
          {e.kind === "todo" ? ` · ${todoLabel(t, todoStatus(e))}` : ""}
          {e.captureState === "pending"
            ? ` · ${t("Original kept · Category needs attention", "원문 보관됨 · 분류 확인 필요")}`
            : ""}
        </span>
      </Item>
    ));
  }

  return (
    <div className="capture-panel">
      <Tabs
        value={view}
        onValueChange={(v) => {
          setView(v as typeof view);
          setSelected("");
          setTopic("all");
        }}
      >
        <TabsList aria-label={t("Saved record types", "저장한 기록 종류")}>
          <TabsTrigger value="todo">{t("To-do", "할 일")}</TabsTrigger>
          <TabsTrigger value="memo">{t("Memo", "메모")}</TabsTrigger>
          <TabsTrigger value="reminders">{t("Notifications", "알림")}</TabsTrigger>
          <TabsTrigger value="recent">{t("Recently saved", "최근 저장")}</TabsTrigger>
        </TabsList>
      </Tabs>
      {error && (
        <ErrorLine>
          {t("Couldn't load all records. {error}", "기록을 모두 불러오지 못했어요. {error}", {
            error,
          })}
          <Button variant="ghost" onClick={() => void refreshCapture()}>
            {t("Load again", "다시 불러오기")}
          </Button>
        </ErrorLine>
      )}
      {selected ? (
        <>
          <Button variant="ghost" onClick={() => setSelected("")}>
            <ArrowLeft size={16} />
            {t("Back to list", "목록으로")}
          </Button>
          {renderSelection()}
        </>
      ) : (
        <>
          {view !== "reminders" && (
            <div className="capture-filters">
              <Select
                label={t("Account tag", "계정 태그")}
                value={tag}
                onValueChange={setTag}
                options={captureTags(t)}
              />
              {view !== "recent" && (
                <>
                  <Tabs value={period} onValueChange={(v) => setPeriod(v as JournalPeriod | "all")}>
                    <TabsList aria-label={t("Record period", "기록 기간")}>
                      <TabsTrigger value="all">{t("All", "전체")}</TabsTrigger>
                      <TabsTrigger value="day">{t("Daily", "일간")}</TabsTrigger>
                      <TabsTrigger value="week">{t("Weekly", "주간")}</TabsTrigger>
                      <TabsTrigger value="month">{t("Monthly", "월간")}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <DatePicker
                    disabled={period === "all"}
                    label={t("Reference date", "기준 날짜")}
                    value={date}
                    onChange={setDate}
                  />
                </>
              )}
              {view === "memo" && (
                <Select
                  label={t("Memo topic", "메모 주제")}
                  value={topic}
                  onValueChange={setTopic}
                  options={getTopicOptions(t, entries)}
                />
              )}
            </div>
          )}
          {renderRecords()}
        </>
      )}
    </div>
  );
}
function EntryEditor({
  item,
  readOnly,
  close,
}: { item: JournalEntry; readOnly: boolean; close: () => void }) {
  const t = useText();
  const [draft, setDraft] = useState(item);
  const [original, setOriginal] = useState(item);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [saved, setSaved] = useState(false);
  async function persist(value: JournalEntry | null) {
    if (readOnly || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    await attempt(
      async () => {
        await mutateRecord("journal", original.id, value, original);
        if (value) {
          setOriginal(value);
          setDraft(value);
          setSaved(true);
        } else setDeleted(true);
        await refreshCapture();
      },
      async (e) => {
        setError(errorMessage(e, t("Could not save the record.", "캡처를 저장하지 못했어요.")));
        await refreshCapture();
      },
      () => {
        setBusy(false);
      },
    );
  }
  if (deleted)
    return (
      <output>
        {t(
          "Deleted the record. You can turn off its notification separately in the Notifications tab.",
          "기록을 삭제했어요. 연결된 알림은 알림 탭에서 별도로 끌 수 있어요.",
        )}
      </output>
    );
  return (
    <form
      className="capture-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void persist({
          ...draft,
          title: draft.title.trim(),
          captureState: "ready",
          updatedAt: new Date().toISOString(),
        });
      }}
    >
      {item.source && (
        <div className="capture-original">
          <span>{t("Original message", "원래 메시지")}</span>
          <p>
            {item.source.text || t("Check it in the original chat.", "원문 대화에서 확인하세요.")}
          </p>
          {item.source.sessionId && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("Go to the original message", "원래 메시지로 이동")}
              onClick={() => {
                if (item.source) openCaptureSource(item.source);
                close();
              }}
            >
              <MessageSquare />
            </Button>
          )}
        </div>
      )}
      <fieldset disabled={readOnly || busy}>
        <label>
          {t("Title", "제목")}
          <Input
            required
            maxLength={200}
            value={draft.title}
            onChange={(e) => {
              setDraft({ ...draft, title: e.target.value });
              setSaved(false);
            }}
          />
        </label>
        <Select
          label={t("Record type", "기록 종류")}
          value={draft.kind}
          onValueChange={(kind) => setDraft({ ...draft, kind: kind as JournalEntry["kind"] })}
          options={[
            { value: "memo", label: t("Memo", "메모") },
            { value: "todo", label: t("To-do", "할 일") },
            { value: "journal", label: t("Journal", "일지") },
          ]}
        />
        <Select
          label={t("Account tag", "계정 태그")}
          value={draft.org}
          onValueChange={(org) =>
            setDraft({ ...draft, org, projectId: org === draft.org ? draft.projectId : "" })
          }
          options={captureTags(t).filter((option) => option.value !== "all")}
        />
        <label>
          {t("Topic", "주제")}
          <Input
            maxLength={40}
            placeholder={t("e.g. Ideas, Travel, Groceries", "예: 아이디어, 여행, 장보기")}
            value={draft.topic || ""}
            onChange={(e) => setDraft({ ...draft, topic: e.target.value })}
          />
        </label>
        <label>
          {t("Record date", "기록 날짜")}
          <DatePicker
            label={t("Record date", "기록 날짜")}
            value={draft.date}
            onChange={(value) => setDraft({ ...draft, date: value, hasDate: true })}
          />
        </label>
        <Checkbox
          checked={!!draft.tentative}
          onChange={(v) => setDraft({ ...draft, tentative: v })}
        >
          {t("Not decided yet", "아직 미정이에요")}
        </Checkbox>
        <label>
          {t("Content", "내용")}
          <Textarea
            rows={5}
            maxLength={20000}
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          />
        </label>
        {withKeys(draft.checklist ?? [], (row) => row.text).map(({ key, item: row }, i) => (
          <Checkbox
            key={key}
            checked={row.done}
            onChange={(done) =>
              setDraft({
                ...draft,
                checklist: (draft.checklist ?? []).map((v, n) => (n === i ? { ...v, done } : v)),
              })
            }
          >
            {row.text}
          </Checkbox>
        ))}
        {draft.kind === "todo" && (
          <Select
            label={t("To-do status", "할 일 상태")}
            value={todoStatus(draft)}
            onValueChange={(v) =>
              setDraft(setTodoStatus(draft, v as Parameters<typeof setTodoStatus>[1]))
            }
            options={todoStatusOptions(t)}
          />
        )}
      </fieldset>
      {draft.reminderId && (
        <p className="capture-muted">
          {t(
            "This record has a notification. Changing the record date doesn't change the notification time.",
            "연결된 알림이 있어요. 기록 날짜를 바꿔도 알림 시간은 바뀌지 않아요.",
          )}{" "}
          <Button
            type="button"
            variant="ghost"
            onClick={() => openCapture({ view: "reminders", id: draft.reminderId, readOnly })}
          >
            {t("View notification", "연결된 알림 보기")}
          </Button>
        </p>
      )}
      {item.sourceUrl && (
        <ChatLink href={item.sourceUrl} org={item.org}>
          <ExternalLink size={16} />
          {t("View original", "원문 보기")}
        </ChatLink>
      )}
      {error && (
        <ErrorLine>
          {error}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setDraft(item);
              setOriginal(item);
              setError("");
            }}
          >
            {t("Load latest", "최신 내용 불러오기")}
          </Button>
        </ErrorLine>
      )}
      {saved && (
        <output>
          {t(
            "Saved. The chat and journal show the same content.",
            "저장했어요. 채팅과 일지에도 같은 내용으로 표시돼요.",
          )}
        </output>
      )}
      {!readOnly && (
        <div className="capture-actions">
          <Button disabled={busy || !draft.title.trim()}>{t("Save", "저장")}</Button>
          <Button
            type="button"
            variant="destructive"
            size="icon"
            disabled={busy}
            aria-label={t("Delete record", "기록 삭제")}
            onClick={() => setDeleting(true)}
          >
            <Trash2 />
          </Button>
        </div>
      )}
      {deleting && (
        <div role="alert">
          <p>
            {t(
              "Delete this record? The original chat stays.",
              "이 기록을 삭제할까요? 원래 대화는 남아요.",
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void persist(null)}
          >
            {t("Delete", "삭제")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDeleting(false)}>
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
    </form>
  );
}
