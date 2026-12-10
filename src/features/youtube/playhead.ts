import { useEffect, useState } from "react";
import type { RefObject } from "react";
export const embedOrigin = "https://www.youtube-nocookie.com";
type State = { position: number; mode: number };
export function usePlayhead(player: RefObject<HTMLIFrameElement | null>, src: string | null) {
  const [report, save] = useState<{ src: string; state: State } | null>(null);
  useEffect(() => {
    const frame = player.current;
    if (!src || !frame) return;
    let seen = false;
    const connect = () => {
      frame.contentWindow?.postMessage(
        JSON.stringify({ event: "listening", id: "t2e-player", channel: "widget" }),
        embedOrigin,
      );
      frame.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"] }),
        embedOrigin,
      );
    };
    function receive(e: MessageEvent) {
      if (
        e.source !== frame?.contentWindow ||
        !e.source ||
        e.origin !== embedOrigin ||
        typeof e.data !== "string" ||
        e.data.length > 100000
      )
        return;
      let message: {
        event?: string;
        info?: number | { currentTime?: unknown; playerState?: unknown };
      };
      try {
        message = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      const info =
        message.event === "infoDelivery" || message.event === "initialDelivery"
          ? message.info
          : null;
      const position = typeof info === "object" ? info?.currentTime : undefined;
      const mode =
        message.event === "onStateChange"
          ? message.info
          : typeof info === "object"
            ? info?.playerState
            : undefined;
      const hasTime =
        typeof position === "number" &&
        Number.isFinite(position) &&
        position >= 0 &&
        position <= 1e8;
      const hasMode =
        typeof mode === "number" && Number.isInteger(mode) && [-1, 0, 1, 2, 3, 5].includes(mode);
      if (!hasTime && !hasMode) return;
      seen = true;
      save((last) => ({
        src: src as string,
        state: {
          position: hasTime ? position : last?.src === src ? last.state.position : 0,
          mode: hasMode ? mode : last?.src === src ? last.state.mode : -1,
        },
      }));
    }
    window.addEventListener("message", receive);
    frame.addEventListener("load", connect);
    connect();
    const attempts = { count: 0 };
    const id = window.setInterval(() => {
      attempts.count += 1;
      if (seen || attempts.count >= 10) window.clearInterval(id);
      else connect();
    }, 700);
    return () => {
      window.clearInterval(id);
      frame.removeEventListener("load", connect);
      window.removeEventListener("message", receive);
    };
  }, [player, src]);
  return report?.src === src ? report?.state : null;
}
export function playbackTime(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
