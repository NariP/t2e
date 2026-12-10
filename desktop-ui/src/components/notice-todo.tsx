import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import type { Notice } from "@/lib/inbox-store";
import { noticeCardDisplay } from "@/lib/notice-display";
import { tagLabel } from "@/lib/orgs";
import { signals } from "@/lib/signals";
import { call } from "@/lib/workspace";
import { Check, ListPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import "./notice-todo.css";

type Todo = { id: string; title: string; date: string; content: string; done: boolean };
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
export function NoticeTodo({ notice }: { notice: Notice }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Todo | null>(null);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(today);
  const [content, setContent] = useState("");
  async function begin() {
    setError("");
    setBusy(true);
    const display = noticeCardDisplay(notice);
    setTitle((display.action || display.title || notice.title).slice(0, 200));
    setDate(today());
    setContent(
      [display.context?.sender, display.context?.location, display.body].filter(Boolean).join("\n"),
    );
    setSaved(null);
    setOpen(true);
    await attempt(
      async () => {
        setSaved(
          await call<Todo | null>("inbox_todo", { org: notice.org, id: notice.id, draft: null }),
        );
      },
      (e) => {
        setError(errorMessage(e, "할 일을 저장하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function save() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const entry = await call<Todo>("inbox_todo", {
          org: notice.org,
          id: notice.id,
          draft: { title: title.trim(), date, content },
        });
        setSaved(entry);
        signals.recordsChange.send("journal");
      },
      (e) => {
        setError(errorMessage(e, "할 일을 저장하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => void begin()}
      >
        {saved ? <Check size={14} /> : <ListPlus size={14} />}할 일 {saved ? "추가됨" : "추가"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="notice-todo-dialog">
          <DialogTitle>알림에서 할 일 추가</DialogTitle>
          <DialogDescription>
            원문 링크와 {tagLabel(notice.org)} 태그가 함께 저장돼요.
          </DialogDescription>
          {saved ? (
            <output data-block="div" className="notice-todo-saved">
              <Check size={18} />
              <div>
                <strong>{saved.title}</strong>
                <p>{saved.date} 할 일에 추가되어 있어요. 일지·투두에서 수정할 수 있어요.</p>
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
                할 일
                <Input
                  required
                  maxLength={200}
                  value={title}
                  disabled={busy}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                할 날짜
                <DatePicker label="할 날짜" value={date} disabled={busy} onChange={setDate} />
              </label>
              <label>
                메모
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
                  취소
                </Button>
                <Button disabled={busy || !title.trim() || !date}>
                  {busy ? "확인 중" : "추가"}
                </Button>
              </div>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
          {saved && (
            <div className="notice-todo-actions">
              <Button onClick={() => setOpen(false)}>닫기</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
