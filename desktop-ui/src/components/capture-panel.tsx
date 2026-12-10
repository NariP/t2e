import { attempt } from "@/lib/attempt";
import {
  type CaptureRequest,
  type SavedRoutine,
  openCapture,
  openCaptureSource,
  refreshCapture,
  useCaptureRecords,
} from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import {
  type JournalEntry,
  type JournalPeriod,
  dateKey,
  inPeriod,
  periodRange,
  setTodoStatus,
  todoStatus,
} from "@/lib/journal-view";
import { ALL, ORGS, SHARED, tagLabel } from "@/lib/orgs";
import { mutateRecord } from "@/lib/records";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowLeft, ExternalLink, MessageSquare, Trash2 } from "lucide-react";
import { useState } from "react";
import { ChatLink } from "./chat-link";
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
const tags = [ALL, SHARED, ...ORGS.map((o) => o.id)].map((value) => ({
  value,
  label: value === ALL ? "모든 태그" : tagLabel(value),
}));
export function CapturePanelHost() {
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
          <DialogTitle>정리한 기록</DialogTitle>
          <DialogDescription>
            채팅에서 저장한 항목을 여기서 그대로 확인하고 수정해요.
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
function CapturePanel({ request, close }: { request: CaptureRequest; close: () => void }) {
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
  const notes = entries
    .filter(
      (e) =>
        (tag === "all" || e.org === tag) &&
        (view === "recent" || e.kind === view) &&
        (view === "recent" || period === "all" || inPeriod(e, range)) &&
        (topic === "all" || e.topic === topic),
    )
    .sort((a, b) => (b.updatedAt || b.date).localeCompare(a.updatedAt || a.date));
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
        <TabsList aria-label="저장한 기록 종류">
          <TabsTrigger value="todo">할 일</TabsTrigger>
          <TabsTrigger value="memo">메모</TabsTrigger>
          <TabsTrigger value="reminders">알림</TabsTrigger>
          <TabsTrigger value="recent">최근 저장</TabsTrigger>
        </TabsList>
      </Tabs>
      {error && (
        <p role="alert">
          기록을 모두 불러오지 못했어요. {error}
          <Button variant="ghost" onClick={() => void refreshCapture()}>
            다시 불러오기
          </Button>
        </p>
      )}
      {selected ? (
        <>
          <Button variant="ghost" onClick={() => setSelected("")}>
            <ArrowLeft size={16} />
            목록으로
          </Button>
          {item ? (
            <EntryEditor key={item.id} item={item} readOnly={!!request.readOnly} close={close} />
          ) : routine ? (
            <ReminderEditor
              key={routine.id}
              item={routine}
              readOnly={!!request.readOnly}
              close={close}
            />
          ) : ready ? (
            <p>항목이 삭제되었거나 조회 권한이 없어요.</p>
          ) : (
            <p>불러오는 중…</p>
          )}
        </>
      ) : (
        <>
          {view !== "reminders" && (
            <div className="capture-filters">
              <Select label="계정 태그" value={tag} onValueChange={setTag} options={tags} />
              {view !== "recent" && (
                <>
                  <Tabs value={period} onValueChange={(v) => setPeriod(v as JournalPeriod | "all")}>
                    <TabsList aria-label="기록 기간">
                      <TabsTrigger value="all">전체</TabsTrigger>
                      <TabsTrigger value="day">일간</TabsTrigger>
                      <TabsTrigger value="week">주간</TabsTrigger>
                      <TabsTrigger value="month">월간</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <DatePicker
                    disabled={period === "all"}
                    label="기준 날짜"
                    value={date}
                    onChange={setDate}
                  />
                </>
              )}
              {view === "memo" && (
                <Select
                  label="메모 주제"
                  value={topic}
                  onValueChange={setTopic}
                  options={[
                    { value: "all", label: "모든 주제" },
                    ...Array.from(
                      new Set(
                        entries
                          .filter((e) => e.kind === "memo")
                          .map((e) => e.topic)
                          .filter((v): v is string => !!v),
                      ),
                    ).map((value) => ({ value, label: value })),
                  ]}
                />
              )}
            </div>
          )}
          {!ready ? (
            <output>기록을 불러오는 중…</output>
          ) : view === "reminders" ? (
            <>
              <p className="capture-muted">
                알림과 작업 예약을 모았어요. Mac과 티투이가 켜져 있어야 실행돼요. 외부 캘린더
                일정과는 별개예요.
              </p>
              {routines.length ? (
                routines
                  .slice()
                  .sort((a, b) => a.nextRun.localeCompare(b.nextRun))
                  .map((r) => (
                    <Item
                      variant="outline"
                      className="capture-list-card"
                      key={r.id}
                      onClick={() => setSelected(r.id)}
                    >
                      <strong>{r.name}</strong>
                      <span>
                        {r.purpose === "reminder" ? "알림" : "작업"} ·{" "}
                        {r.enabled ? "예약 켜짐" : "예약 꺼짐"} ·{" "}
                        {r.afterRoutine
                          ? "선행 작업 완료 후"
                          : new Date(r.nextRun).toLocaleString("ko-KR")}
                      </span>
                    </Item>
                  ))
              ) : (
                <p>등록된 알림이 없어요.</p>
              )}
            </>
          ) : notes.length ? (
            notes.map((e) => (
              <Item
                variant="outline"
                className="capture-list-card"
                key={e.id}
                onClick={() => setSelected(e.id)}
              >
                <span className="capture-line">
                  <span className="capture-badge">{tagLabel(e.org)}</span>
                  {e.topic && <span>{e.topic}</span>}
                  {e.tentative && <span>미정</span>}
                </span>
                <strong>{e.title}</strong>
                <span>
                  {e.date}
                  {e.kind === "todo"
                    ? ` · ${{ todo: "할 일", "in-progress": "진행 중", waiting: "대기", done: "완료" }[todoStatus(e)]}`
                    : ""}
                  {e.captureState === "pending" ? " · 원문 보관됨 · 분류 확인 필요" : ""}
                </span>
              </Item>
            ))
          ) : (
            <p>이 기간에 저장된 항목이 없어요.</p>
          )}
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
        setError(errorMessage(e, "캡처를 저장하지 못했어요."));
        await refreshCapture();
      },
      () => {
        setBusy(false);
      },
    );
  }
  if (deleted)
    return <output>기록을 삭제했어요. 연결된 알림은 알림 탭에서 별도로 끌 수 있어요.</output>;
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
          <span>원래 메시지</span>
          <p>{item.source.text || "원문 대화에서 확인하세요."}</p>
          {item.source.sessionId && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="원래 메시지로 이동"
              onClick={() => {
                if (item.source) openCaptureSource(item.source);
                close();
              }}
            >
              <MessageSquare size={16} />
            </Button>
          )}
        </div>
      )}
      <fieldset disabled={readOnly || busy}>
        <label>
          제목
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
          label="기록 종류"
          value={draft.kind}
          onValueChange={(kind) => setDraft({ ...draft, kind: kind as JournalEntry["kind"] })}
          options={[
            { value: "memo", label: "메모" },
            { value: "todo", label: "할 일" },
            { value: "journal", label: "일지" },
          ]}
        />
        <Select
          label="계정 태그"
          value={draft.org}
          onValueChange={(org) =>
            setDraft({ ...draft, org, projectId: org === draft.org ? draft.projectId : "" })
          }
          options={tags.filter((t) => t.value !== "all")}
        />
        <label>
          주제
          <Input
            maxLength={40}
            placeholder="예: 아이디어, 여행, 장보기"
            value={draft.topic || ""}
            onChange={(e) => setDraft({ ...draft, topic: e.target.value })}
          />
        </label>
        <label>
          기록 날짜
          <DatePicker
            label="기록 날짜"
            value={draft.date}
            onChange={(value) => setDraft({ ...draft, date: value, hasDate: true })}
          />
        </label>
        <Checkbox
          checked={!!draft.tentative}
          onChange={(v) => setDraft({ ...draft, tentative: v })}
        >
          아직 미정이에요
        </Checkbox>
        <label>
          내용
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
            label="할 일 상태"
            value={todoStatus(draft)}
            onValueChange={(v) =>
              setDraft(setTodoStatus(draft, v as Parameters<typeof setTodoStatus>[1]))
            }
            options={[
              { value: "todo", label: "할 일" },
              { value: "in-progress", label: "진행 중" },
              { value: "waiting", label: "대기" },
              { value: "done", label: "완료" },
            ]}
          />
        )}
      </fieldset>
      {draft.reminderId && (
        <p className="capture-muted">
          연결된 알림이 있어요. 기록 날짜를 바꿔도 알림 시간은 바뀌지 않아요.{" "}
          <Button
            type="button"
            variant="ghost"
            onClick={() => openCapture({ view: "reminders", id: draft.reminderId, readOnly })}
          >
            연결된 알림 보기
          </Button>
        </p>
      )}
      {item.sourceUrl && (
        <ChatLink href={item.sourceUrl} org={item.org}>
          <ExternalLink size={16} />
          원문 보기
        </ChatLink>
      )}
      {error && (
        <div role="alert">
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
            최신 내용 불러오기
          </Button>
        </div>
      )}
      {saved && <output>저장했어요. 채팅과 일지에도 같은 내용으로 표시돼요.</output>}
      {!readOnly && (
        <div className="capture-actions">
          <Button disabled={busy || !draft.title.trim()}>저장</Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={busy}
            aria-label="기록 삭제"
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={16} />
          </Button>
        </div>
      )}
      {deleting && (
        <div role="alert">
          <p>이 기록을 삭제할까요? 원래 대화는 남아요.</p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void persist(null)}
          >
            삭제
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDeleting(false)}>
            취소
          </Button>
        </div>
      )}
    </form>
  );
}
function ReminderEditor({
  item,
  readOnly,
  close,
}: { item: SavedRoutine; readOnly: boolean; close: () => void }) {
  const [draft, setDraft] = useState(item);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const dt = new Date(draft.nextRun);
  const local = Number.isFinite(dt.getTime())
    ? new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : "";
  async function save() {
    setBusy(true);
    setMessage("");
    await attempt(
      async () => {
        if (nativeWorkspace) await call("save_routine", { item: draft });
        else await mutateRecord("routines", draft.id, draft, item);
        await refreshCapture();
        setMessage("알림 설정을 저장했어요.");
      },
      (e) => {
        setMessage(errorMessage(e, "캡처를 저장하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <form
      className="capture-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3>{item.name}</h3>
      <p>실행 위치: Mac · Mac과 티투이가 켜져 있어야 실행돼요.</p>
      {item.source && (
        <div className="capture-original">
          <p>{item.source.text}</p>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              if (item.source) openCaptureSource(item.source);
              close();
            }}
          >
            <MessageSquare size={16} />
            원래 메시지
          </Button>
        </div>
      )}
      <fieldset disabled={readOnly || busy}>
        {draft.afterRoutine ? (
          <p>선행 루틴 완료 후 실행하는 예약이에요.</p>
        ) : (
          <label>
            다음 실행
            <Input
              required
              type="datetime-local"
              value={local}
              onChange={(e) => {
                if (e.target.value)
                  setDraft({ ...draft, nextRun: new Date(e.target.value).toISOString() });
              }}
            />
          </label>
        )}
        <Checkbox checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })}>
          알림 예약 켜기
        </Checkbox>
      </fieldset>
      <p>최근 결과: {item.lastStatus || "아직 실행하지 않았어요"}</p>
      {!readOnly && <Button disabled={busy}>저장</Button>}
      {message && <output>{message}</output>}
    </form>
  );
}
