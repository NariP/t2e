import { useRef, useState } from "react";
import { Icon } from "../../components/shell/SidebarIcon";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { mutate } from "./api";

export function StartComposer({
  space,
  ko,
  onStart,
}: { space: string; ko: boolean; onStart: (thread: string, text: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  async function submit() {
    if (locked.current || !text.trim()) return;
    locked.current = true;
    setBusy(true);
    setError("");
    const title = ko ? "새 대화" : "New conversation";
    try {
      const { id } = await mutate<{ id: string }>({
        kind: "newThread",
        space,
        title,
      });
      onStart(id, text);
    } catch (reason) {
      setError(String(reason));
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="today-composer-dock">
      <form
        className="today-composer work-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {error && <p role="alert">{error}</p>}
        <Label>
          <span className="sr-only">{ko ? "메시지" : "Message"}</span>
          <Textarea
            value={text}
            disabled={busy}
            placeholder={ko ? "티투이에게 할 일을 알려주세요" : "Tell t2e what to work on"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </Label>
        <div className="compact-composebar">
          <Button type="submit" disabled={busy || !text.trim()}>
            <Icon name="ArrowUp" />
            <span className="sr-only">{ko ? "보내기" : "Send"}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
