import { useText } from "@/features/organizations/language";
import { useBots } from "@/lib/bots";
import { isFirstLoad } from "@/lib/chat-loading";
import type { Session } from "@/lib/workspace";
import { useLayoutEffect, useRef, useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import "./chat-loading.css";
export function ChatLoading({ session }: { session?: Session }) {
  return session ? <Cover key={session.id} session={session} /> : null;
}
function Cover({ session }: { session: Session }) {
  const t = useText();
  const bot = useBots().find((b) => b.id === session.botId);
  const loading = isFirstLoad(session);
  const [shown, setShown] = useState(loading);
  if (loading && !shown) setShown(true);
  const cover = useRef<HTMLOutputElement>(null);
  const isLeaving = shown && !loading;
  useLayoutEffect(() => {
    if (!isLeaving) return;
    let stale = false;
    const fades = cover.current?.getAnimations?.() ?? [];
    void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => {
      if (!stale) setShown(false);
    });
    return () => {
      stale = true;
    };
  }, [isLeaving]);
  if (!shown) return null;
  return (
    <output
      ref={cover}
      data-block="div"
      className="chat-loading absolute inset-0 z-[9] bg-background opacity-100 transition-opacity duration-300 data-[leaving]:pointer-events-none data-[leaving]:opacity-0"
      data-leaving={isLeaving ? "" : undefined}
      aria-hidden={isLeaving || undefined}
    >
      <span
        data-block="div"
        className="flex h-full flex-col items-center justify-center gap-2.5 text-[13px] text-muted-foreground"
      >
        <span className="inline-flex animate-[chat-loading-breathe_1.6s_ease-in-out_infinite] overflow-hidden rounded-full">
          {bot ? (
            <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="think" size={56} />
          ) : (
            <img src="/brand/t2e-face-64.webp" width={56} height={56} alt="" />
          )}
        </span>
        {t("Loading chat…", "대화 불러오는 중…")}
      </span>
    </output>
  );
}
