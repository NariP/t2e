import type { BotRow } from "@/lib/bots";
import { useEffect, useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import "./chat-loading.css";
const FADE_MS = 300;
export function ChatLoading({ loading, bot }: { loading: boolean; bot?: BotRow }) {
  const [mounted, setMounted] = useState(loading);
  useEffect(() => {
    if (loading) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), FADE_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  if (!loading && !mounted) return null;
  return (
    <output
      data-block="div"
      className="chat-loading h-[45vh] opacity-100 transition-opacity duration-300 data-[leaving]:pointer-events-none data-[leaving]:h-0 data-[leaving]:opacity-0 motion-reduce:transition-none"
      data-leaving={loading ? undefined : ""}
    >
      <span
        data-block="div"
        className="relative top-[16vh] z-[1] flex flex-col items-center gap-2.5 text-[13px] text-muted-foreground"
      >
        <span className="inline-flex animate-[chat-loading-breathe_1.6s_ease-in-out_infinite] overflow-hidden rounded-full motion-reduce:animate-none">
          {bot ? (
            <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="think" size={56} />
          ) : (
            <img src="/brand/t2e-face-64.webp" width={56} height={56} alt="" />
          )}
        </span>
        대화 불러오는 중…
      </span>
    </output>
  );
}
