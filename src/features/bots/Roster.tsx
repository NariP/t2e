import { useState } from "react";
import { Button } from "../../components/ui/button";
import type { Language } from "../onboarding/model";
import type { Bot } from "../workspace/api";
import { BotAvatar, type BotMood } from "./BotAvatar";
import { botAction } from "./controls";
import "./spirit.css";

function botMood(status: string): BotMood {
  switch (status) {
    case "running":
    case "assigned":
      return "work";
    case "waiting":
    case "queued":
      return "wait";
    case "completed":
      return "done";
    case "failed":
      return "fail";
    case "paused":
      return "paused";
    default:
      return "idle";
  }
}
export function BotRoster({
  bots,
  compact = false,
  selected,
  select,
  onChange,
  language,
}: {
  bots: Bot[];
  compact?: boolean;
  selected: string;
  select: (id: string) => void;
  onChange: () => void;
  language: Language;
}) {
  const [error, setError] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const ko = language === "ko";
  async function reorder(from: string, to: string) {
    const source = bots.find((b) => b.id === from);
    const target = bots.find((b) => b.id === to);
    if (!source || !target || source.org !== target.org || from === to) return;
    const ids = bots.filter((b) => b.org === source.org).map((b) => b.id);
    ids.splice(ids.indexOf(from), 1);
    ids.splice(
      bots.filter((b) => b.org === source.org).findIndex((b) => b.id === to),
      0,
      from,
    );
    try {
      await botAction(source.org, { kind: "reorder", ids });
      onChange();
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <div className="bot-roster">
      {bots.map((b, i) => {
        const status = b.status ?? "idle";
        const line =
          status === "queued" || status === "waiting"
            ? ko
              ? "순서를 기다리는 중"
              : "Waiting in queue"
            : b.line ||
              (status === "idle" ? (ko ? "쉬는 중" : "Idle") : ko ? "진행 중" : "Working");
        return (
          <div key={b.id}>
            <Button
              variant="ghost"
              className={
                compact
                  ? `bot-roster-row draggable${selected === b.id ? " selected" : ""}${b.gated ? " is-waiting" : ""}`
                  : undefined
              }
              aria-label={b.name}
              aria-pressed={selected === b.id}
              draggable
              onDragStart={(e) => {
                setMoving(b.id);
                e.dataTransfer.setData("text/x-t2e-bot", b.id);
              }}
              onDragOver={(e) => {
                if (moving !== null) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                void reorder(e.dataTransfer.getData("text/x-t2e-bot"), b.id);
                setMoving(null);
              }}
              onDragEnd={() => setMoving(null)}
              onClick={() => select(b.id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (e.altKey && step && bots[i + step]) {
                  e.preventDefault();
                  void reorder(b.id, bots[i + step].id);
                }
              }}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            >
              <BotAvatar id={b.id} mood={botMood(status)} motion={b.motion !== false} />
              {compact ? (
                <span className="bot-roster-text">
                  <span className="bot-roster-name">
                    <strong>{b.name}</strong>
                  </span>
                  <span className="bot-roster-line">{line}</span>
                </span>
              ) : (
                b.name
              )}
            </Button>
            {!compact && <small>{line}</small>}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
