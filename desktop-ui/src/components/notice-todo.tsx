import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { localDateKey } from "@/lib/format";
import { type Notice, refreshInbox } from "@/lib/inbox-store";
import type { LinkedTodo } from "@/lib/ipc.generated";
import { noticeCardDisplay } from "@/lib/notice-display";
import { organizationName, useOrganizations } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { Check, ListPlus } from "lucide-react";
import { useState } from "react";
import { Hint } from "./notice-actions";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import "./notice-todo.css";

export function NoticeTodo({ notice, compact = false }: { notice: Notice; compact?: boolean }) {
  const t = useText();
  const organizations = useOrganizations();
  const saveFailed = { en: "Could not save the to-do.", ko: "할 일을 저장하지 못했어요." };
  const [open, setOpen] = useState(false);
  const { busy, error, run: execute } = useAction("");
  const [saved, setSaved] = useState<LinkedTodo | null>(null);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(localDateKey);
  const [content, setContent] = useState("");
  async function begin() {
    const display = noticeCardDisplay(notice, t);
    setTitle((display.action || display.title || notice.title).slice(0, 200));
    setDate(localDateKey());
    setContent(
      [display.context?.sender, display.context?.location, display.body].filter(Boolean).join("\n"),
    );
    setSaved(null);
    setOpen(true);
    await execute(
      async () => {
        setSaved(await call("inbox_todo", { org: notice.org, id: notice.id, draft: null }));
      },
      (e) => errorMessage(e, saveFailed),
    );
  }
  async function save() {
    await execute(
      async () => {
        const entry = await call("inbox_todo", {
          org: notice.org,
          id: notice.id,
          draft: { title: title.trim(), date, content },
        });
        await refreshInbox();
        setSaved(entry);
      },
      (e) => errorMessage(e, saveFailed),
    );
  }
  const label = saved ? t("To-do added", "할 일 추가됨") : t("Add to-do", "할 일 추가");
  const Icon = saved ? Check : ListPlus;
  return (
    <>
      {compact ? (
        <Hint label={label}>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={label}
            disabled={busy}
            onClick={() => void begin()}
          >
            <Icon />
          </Button>
        </Hint>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void begin()}
        >
          <Icon size={14} />
          {label}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="notice-todo-dialog">
          <DialogTitle>{t("Add a to-do from the notification", "알림에서 할 일 추가")}</DialogTitle>
          <DialogDescription>
            {t(
              "The original link and the {org} tag are saved with it.",
              "원문 링크와 {org} 태그가 함께 저장돼요.",
              { org: organizationName(notice.org, t, organizations) },
            )}
          </DialogDescription>
          {saved ? (
            <output data-block="div" className="notice-todo-saved">
              <Check size={18} />
              <div>
                <strong>{saved.title}</strong>
                <p>
                  {t(
                    "Added to the to-dos for {date}. You can edit it in Journal & To-dos.",
                    "{date} 할 일에 추가되어 있어요. 일지·투두에서 수정할 수 있어요.",
                    { date: saved.date },
                  )}
                </p>
              </div>
            </output>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim()) void save();
              }}
            >
              <label>
                {t("To-do", "할 일")}
                <Input
                  required
                  maxLength={200}
                  value={title}
                  disabled={busy}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                {t("Due date", "할 날짜")}
                <DatePicker
                  label={t("Due date", "할 날짜")}
                  value={date}
                  disabled={busy}
                  onChange={setDate}
                />
              </label>
              <label>
                {t("Memo", "메모")}
                <Textarea
                  rows={4}
                  maxLength={10000}
                  value={content}
                  disabled={busy}
                  onChange={(e) => setContent(e.target.value)}
                />
              </label>
              <div className="notice-todo-actions">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                >
                  {t("Cancel", "취소")}
                </Button>
                <Button disabled={busy || !title.trim() || !date}>
                  {busy ? t("Checking…", "확인 중") : t("Add", "추가")}
                </Button>
              </div>
            </form>
          )}
          <ErrorLine>{error}</ErrorLine>
          {saved && (
            <div className="notice-todo-actions">
              <Button onClick={() => setOpen(false)}>{t("Close", "닫기")}</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
