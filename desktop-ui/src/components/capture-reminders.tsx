import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { type SavedRoutine, openCaptureSource, refreshCapture } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { mutateRecord } from "@/lib/records";
import { call, nativeWorkspace } from "@/lib/workspace";
import { MessageSquare } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Item } from "./ui/rows";

function reminderLine(t: Text, r: SavedRoutine) {
  const kind = r.purpose === "reminder" ? t("Notification", "알림") : t("Task", "작업");
  const state = r.enabled ? t("Schedule on", "예약 켜짐") : t("Schedule off", "예약 꺼짐");
  const when = r.afterRoutine
    ? t("After the preceding task is done", "선행 작업 완료 후")
    : formatDateTime(r.nextRun);
  return `${kind} · ${state} · ${when}`;
}

export function ReminderList({
  routines,
  onSelect,
}: { routines: SavedRoutine[]; onSelect: (id: string) => void }) {
  const t = useText();
  const sorted = routines.slice().sort((a, b) => a.nextRun.localeCompare(b.nextRun));
  return (
    <>
      <p className="capture-muted">
        {t(
          "Notification and task schedules in one place. They run only while the Mac and T2E are on. They're separate from outside calendar events.",
          "알림과 작업 예약을 모았어요. Mac과 티투이가 켜져 있어야 실행돼요. 외부 캘린더 일정과는 별개예요.",
        )}
      </p>
      {routines.length ? (
        sorted.map((r) => (
          <Item
            variant="outline"
            className="capture-list-card"
            key={r.id}
            onClick={() => onSelect(r.id)}
          >
            <strong>{r.name}</strong>
            <span>{reminderLine(t, r)}</span>
          </Item>
        ))
      ) : (
        <p>{t("No notifications set up.", "등록된 알림이 없어요.")}</p>
      )}
    </>
  );
}

export function ReminderEditor({
  item,
  readOnly,
  close,
}: { item: SavedRoutine; readOnly: boolean; close: () => void }) {
  const t = useText();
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
        setMessage(t("Saved the notification settings.", "알림 설정을 저장했어요."));
      },
      (e) => {
        setMessage(errorMessage(e, t("Could not save the record.", "캡처를 저장하지 못했어요.")));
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
      <p>
        {t(
          "Runs on: Mac · Runs only while the Mac and T2E are on.",
          "실행 위치: Mac · Mac과 티투이가 켜져 있어야 실행돼요.",
        )}
      </p>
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
            {t("Original message", "원래 메시지")}
          </Button>
        </div>
      )}
      <fieldset disabled={readOnly || busy}>
        {draft.afterRoutine ? (
          <p>
            {t(
              "This schedule runs after the preceding routine is done.",
              "선행 루틴 완료 후 실행하는 예약이에요.",
            )}
          </p>
        ) : (
          <label>
            {t("Next run", "다음 실행")}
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
          {t("Turn on the notification schedule", "알림 예약 켜기")}
        </Checkbox>
      </fieldset>
      <p>
        {t("Last result: {status}", "최근 결과: {status}", {
          status: item.lastStatus || t("Hasn't run yet", "아직 실행하지 않았어요"),
        })}
      </p>
      {!readOnly && <Button disabled={busy}>{t("Save", "저장")}</Button>}
      {message && <output>{message}</output>}
    </form>
  );
}
