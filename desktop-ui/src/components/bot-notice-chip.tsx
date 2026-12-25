import { type Text, useText } from "@/features/organizations/language";
import { botWatches, openBotPage, readHandoffs, sessionIndex, useWorkspacePart } from "@/lib/bots";
import type { Notice } from "@/lib/inbox-store";
import { signals } from "@/lib/signals";
import { useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { Pressable } from "./ui/rows";
import "./bots.css";
function endsWithFinalConsonant(name: string) {
  const trimmed = name.trim();
  const c = trimmed.charCodeAt(trimmed.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 !== 0;
}

const noticeStates = {
  busy: { key: "busy", mood: "work", className: "is-busy" },
  done: { key: "done", mood: "done", className: "is-done" },
  proposed: { key: "proposed", mood: "wait", className: "is-proposed" },
  watching: { key: "watching", mood: "idle", className: "is-watching" },
} as const;

type NoticeStateKey = keyof typeof noticeStates;

function chipLabel(t: Text, key: NoticeStateKey, name: string) {
  const values = { name };
  const final = endsWithFinalConsonant(name);
  const labels: Record<NoticeStateKey, string> = final
    ? {
        busy: t("{name} is handling it", "{name}이 처리 중", values),
        done: t("{name} handled it", "{name}이 처리함", values),
        proposed: t("{name} made a suggestion", "{name}이 제안했어요", values),
        watching: t("{name} is watching", "{name}이 보고 있어요", values),
      }
    : {
        busy: t("{name} is handling it", "{name}가 처리 중", values),
        done: t("{name} handled it", "{name}가 처리함", values),
        proposed: t("{name} made a suggestion", "{name}가 제안했어요", values),
        watching: t("{name} is watching", "{name}가 보고 있어요", values),
      };
  return labels[key];
}

function noticeState(hasHandoff: boolean, busy: boolean, proposed: boolean) {
  if (hasHandoff) return busy ? noticeStates.busy : noticeStates.done;
  return proposed ? noticeStates.proposed : noticeStates.watching;
}
export function BotNoticeChip({ notice: n }: { notice: Notice }) {
  const t = useText();
  const bots = useWorkspacePart((d) => d.bots);
  const [handoffs, setHandoffs] = useState(readHandoffs);
  signals.botHandoff.useOn(() => setHandoffs(readHandoffs()));
  const h = handoffs[n.id];
  const chat = useWorkspacePart((d) => (h ? sessionIndex(d.sessions).get(h.sessionId) : undefined));
  const bot =
    (h && bots?.find((b) => b.id === h.botId)) ||
    bots?.find((b) => (b.status === "active" || b.status === "paused") && botWatches(b, n));
  if (!bot) return null;
  const busy = chat && ["running", "queued", "waiting"].includes(chat.status);
  const proposed = !h && !!bot.watchSeen?.includes(n.id);
  const state = noticeState(!!h, !!busy, proposed);
  const label = chipLabel(t, state.key, bot.name);
  return (
    <Pressable
      type="button"
      className={`bot-notice-chip ${state.className}`}
      title={t("{label} · Click to open the bot screen", "{label} · 눌러서 봇 화면 열기", {
        label,
      })}
      onClick={() => openBotPage(bot.id)}
    >
      <BotAvatar
        spec={normalizeAvatar(bot.avatar, bot.id)}
        mood={state.mood}
        size={18}
        alerts={h || n.read ? 0 : 1}
      />
      <span>{label}</span>
    </Pressable>
  );
}
