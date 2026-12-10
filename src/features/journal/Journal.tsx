import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { usePreferences } from "../organizations/preferences-store";
import { useDirectory } from "../organizations/store";
import { mutate, query } from "../workspace/api";
import { type Period, dateKey, periodRange } from "./period";
interface RecordEntry {
  id: number;
  org: string;
  project: string | null;
  kind: "todo" | "journal" | "memo" | "idea" | "reminder";
  remindAt: number | null;
  deliveredAt: number | null;
  day: string;
  tag: string;
  title: string;
  body: string;
  source: number | null;
  sourceThread: string | null;
  sourceSpace: string | null;
  sourceArchived: 0 | 1;
  evidence: string;
}
interface Props {
  org: string | null;
  project?: string;
  ko: boolean;
  onOpen: (space: string, thread: string, archived: boolean, source: number) => void;
}
export function Journal({ org, project, ko, onOpen }: Props) {
  const { directory } = useDirectory();
  const privacy = usePreferences().value?.privacy;
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [day, setDay] = useState(() => dateKey());
  const [period, setPeriod] = useState<Period>("day");
  const [tag, setTag] = useState("");
  const [items, setItems] = useState<RecordEntry[]>([]);
  const [edit, setEdit] = useState<RecordEntry | null>(null);
  const [change, setChange] = useState<{
    id: number;
    mode: "complete" | "delete";
    evidence: string;
  } | null>(null);
  const [refresh, setRefresh] = useState(() => new AbortController());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    async function load() {
      const range = periodRange(day, period);
      const items = await query<RecordEntry[]>({
        kind: "entries",
        org,
        project: project ?? null,
        tag,
        ...range,
      });
      if (live && !refresh.signal.aborted) {
        setItems(items);
        setError("");
      }
    }
    void load().catch((e) => {
      if (live) setError(String(e));
    });
    return () => {
      live = false;
    };
  }, [org, project, day, period, tag, refresh]);
  async function save() {
    setBusy(true);
    await attempt(
      async () => {
        if (change?.mode === "complete")
          await mutate({ kind: "completeEntry", id: change.id, evidence: change.evidence });
        else if (change?.mode === "delete") await mutate({ kind: "deleteEntry", id: change.id });
        else if (edit) {
          const { id, org, project, kind, day, tag, title, body, source, remindAt } = edit;
          await mutate({
            kind: "saveEntry",
            entry: {
              id: id || null,
              org,
              project,
              kind,
              day,
              tag,
              title,
              body,
              source,
              remindAt: kind === "reminder" ? remindAt : null,
            },
          });
        }
        setEdit(null);
        setChange(null);
        refresh.abort();
        setRefresh(new AbortController());
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  function start() {
    setChange(null);
    setEdit({
      id: 0,
      org: org ?? "",
      project: project ?? null,
      day,
      tag,
      kind: "todo",
      title: "",
      body: "",
      source: null,
      sourceSpace: null,
      sourceThread: null,
      sourceArchived: 0,
      evidence: "",
      remindAt: null,
      deliveredAt: null,
    });
  }
  return (
    <section aria-label={t("Journal and tasks", "일지와 할 일")}>
      <div className="workspace-options">
        <Label>
          {t("Date", "날짜")}
          <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        </Label>
        <Label>
          {t("Period", "기간")}
          <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            <option value="day">{t("Day", "하루")}</option>
            <option value="week">{t("Week", "주간")}</option>
            <option value="month">{t("Month", "월간")}</option>
          </Select>
        </Label>
        <Label>
          {t("Filter by tag", "태그로 찾기")}
          <Input value={tag} onChange={(e) => setTag(e.target.value)} />
        </Label>
      </div>
      <Button variant="outline" onClick={start}>
        {t("New entry", "새 기록")}
      </Button>
      {items
        .filter(
          (item) =>
            directory?.organizations.some((o) => o.id === item.org) &&
            !(privacy?.enabled && item.sourceSpace && privacy.bots.includes(item.sourceSpace)),
        )
        .map((item) => (
          <article key={item.id}>
            <h4>{item.title}</h4>
            <p>
              {item.day} · {item.kind} {item.tag}
            </p>
            <p>{item.body}</p>
            {item.remindAt && (
              <p>
                <time dateTime={new Date(item.remindAt * 1000).toISOString()}>
                  {new Date(item.remindAt * 1000).toLocaleString()}
                </time>{" "}
                · {item.deliveredAt ? t("Delivered", "알림 전달됨") : t("Scheduled", "알림 예약됨")}
              </p>
            )}
            {item.evidence && (
              <p>
                {t("Completed", "완료")} · {item.evidence}
              </p>
            )}
            {item.source !== null && item.sourceSpace && item.sourceThread && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (item.sourceSpace && item.sourceThread && item.source !== null)
                    onOpen(
                      item.sourceSpace,
                      item.sourceThread,
                      item.sourceArchived === 1,
                      item.source,
                    );
                }}
              >
                {t("Original message", "원본 메시지")}
              </Button>
            )}
            {item.kind === "todo" && !item.evidence && (
              <Button
                variant="ghost"
                onClick={() => {
                  setEdit(null);
                  setChange({ id: item.id, mode: "complete", evidence: "" });
                }}
              >
                {t("Mark complete", "완료 처리")}
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                setChange(null);
                setEdit(item);
              }}
            >
              {t("Edit entry", "기록 수정")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setEdit(null);
                setChange({ id: item.id, mode: "delete", evidence: "" });
              }}
            >
              {t("Delete entry", "기록 삭제")}
            </Button>
          </article>
        ))}
      {edit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Label>
            {t("Entry organization", "기록 조직")}
            <Select
              required
              disabled={Boolean(org || edit.id)}
              value={edit.org}
              onChange={(e) => setEdit({ ...edit, org: e.target.value })}
            >
              <option value="">{t("Select organization", "조직 선택")}</option>
              {directory?.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Label>
          <Label>
            {t("Entry type", "기록 유형")}
            <Select
              disabled={Boolean(edit.id && ["todo", "journal"].includes(edit.kind))}
              value={edit.kind}
              onChange={(e) => setEdit({ ...edit, kind: e.target.value as RecordEntry["kind"] })}
            >
              {(!edit.id || ["todo", "journal"].includes(edit.kind)) && (
                <>
                  <option value="todo">{t("Task", "할 일")}</option>
                  <option value="journal">{t("Work log", "작업 일지")}</option>
                </>
              )}
              <option value="memo">{t("Memo", "메모")}</option>
              <option value="idea">{t("Idea", "아이디어")}</option>
              <option value="reminder">{t("Reminder", "알림 예약")}</option>
            </Select>
          </Label>
          {edit.kind === "reminder" && (
            <Label>
              {t("Remind at", "알림 시각")}
              <Input
                type="datetime-local"
                required
                value={
                  edit.remindAt
                    ? new Date(
                        edit.remindAt * 1000 -
                          new Date(edit.remindAt * 1000).getTimezoneOffset() * 60_000,
                      )
                        .toISOString()
                        .slice(0, 16)
                    : ""
                }
                onChange={(e) =>
                  setEdit({
                    ...edit,
                    remindAt: e.currentTarget.value
                      ? Math.floor(new Date(e.currentTarget.value).getTime() / 1000)
                      : null,
                  })
                }
              />
            </Label>
          )}
          <Label>
            {t("Entry date", "기록 날짜")}
            <Input
              required
              type="date"
              value={edit.day}
              onChange={(e) => setEdit({ ...edit, day: e.target.value })}
            />
          </Label>
          <Label>
            {t("Title", "제목")}
            <Input
              required
              value={edit.title}
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
            />
          </Label>
          <Label>
            {t("Tag", "태그")}
            <Input value={edit.tag} onChange={(e) => setEdit({ ...edit, tag: e.target.value })} />
          </Label>
          <Label>
            {t("Details", "내용")}
            <Textarea
              value={edit.body}
              onChange={(e) => setEdit({ ...edit, body: e.target.value })}
            />
          </Label>
          <Button disabled={busy} type="submit">
            {t("Save entry", "기록 저장")}
          </Button>
          <Button variant="ghost" onClick={() => setEdit(null)}>
            {t("Cancel", "취소")}
          </Button>
        </form>
      )}
      {change && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {change.mode === "complete" && (
            <Label>
              {t("Completion evidence", "완료 근거")}
              <Textarea
                required
                value={change.evidence}
                onChange={(e) => setChange({ ...change, evidence: e.target.value })}
              />
            </Label>
          )}
          <Button type="submit" disabled={busy}>
            {change.mode === "delete"
              ? t("Confirm deletion", "삭제 확인")
              : t("Save completion", "완료 저장")}
          </Button>
          <Button variant="ghost" onClick={() => setChange(null)}>
            {t("Cancel", "취소")}
          </Button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
