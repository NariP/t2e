import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useLiveInterval } from "@/lib/host-events";
import { usePackSwitch } from "@/lib/language-packs";
import { applyProfileLanguage } from "@/lib/profile-language";
import { readStored, watchStored } from "@/lib/stored";
import { type TiiMood, drawTiiPet } from "@/lib/tii-pet";
import { call } from "@/lib/workspace";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Pressable } from "./ui/rows";
import "./desktop-pet.css";

const petMoveFailed = {
  en: "Could not move the desktop pet.",
  ko: "데스크톱 펫을 움직이지 못했어요.",
};

function workingCaption(t: Text, working: number) {
  if (!working) return t("Tii", "티이");
  return working === 1
    ? t("1 task running", "1개 작업 중")
    : t("{count} tasks running", "{count}개 작업 중", { count: working });
}

type Waiting = { sessionId: string; title: string; botId?: string | null; org?: string | null };

function resolveMood(motion: string, working: number, talking: boolean): TiiMood {
  if (talking) return "talk";
  if (working > 0) return "work";
  if (motion === "wave" || motion === "dance" || motion === "work" || motion === "talk") {
    return motion;
  }
  return "idle";
}

function readReducedMotion(): boolean {
  const storedOff = readStored("t2e.bot-motion") === "off";
  const mediaReduced =
    typeof window !== "undefined" &&
    (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
  return storedOff || mediaReduced;
}

export function DesktopPet() {
  usePackSwitch(true);
  const t = useText();
  const [motion, setMotion] = useState("idle");
  const [working, setWorking] = useState(0);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [error, setError] = useState("");
  const [reduced, setReduced] = useState(readReducedMotion);
  const inflight = useRef(false);
  const again = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lookRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0, hovered: false });
  const hopAtRef = useRef(0);
  const hide = useHide();

  useEffect(() => {
    document.documentElement.classList.add("pet-window");
    return () => document.documentElement.classList.remove("pet-window");
  }, []);

  useEffect(() => {
    const sync = () => setReduced(readReducedMotion());
    const unwatch = watchStored("t2e.bot-motion", sync);
    const mq =
      typeof window !== "undefined"
        ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
        : null;
    mq?.addEventListener?.("change", sync);
    return () => {
      unwatch();
      mq?.removeEventListener?.("change", sync);
    };
  }, []);

  const read = () => {
    if (inflight.current) {
      again.current = true;
      return;
    }
    inflight.current = true;
    void attempt(
      async () => {
        const state = await call("desktop_pet_state");
        await applyProfileLanguage(state);
        setMotion(state.motion ?? "idle");
        setWorking(state.working);
        setWaiting(state.waiting ?? []);
      },
      () => {
        setMotion("idle");
      },
      () => {
        inflight.current = false;
        if (again.current) {
          again.current = false;
          read();
        }
      },
    );
  };

  useLiveInterval(read, ["t2e:jobs", "t2e:workspace-changed"], 2000, 30000);
  const reread = useEffectEvent(read);
  const shown = useRef(hide);
  useEffect(() => {
    if (shown.current === hide) return;
    shown.current = hide;
    reread();
  }, [hide]);

  const asks = waiting.filter(
    (item) =>
      !(
        hide.on &&
        ((item.org && hide.orgs.includes(item.org)) ||
          (item.botId && hide.bots.includes(item.botId)))
      ),
  );
  const first = asks[0];
  const mood = resolveMood(motion, working, !!first);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = 144;
    if (canvas.width !== cssSize * dpr || canvas.height !== cssSize * dpr) {
      canvas.width = cssSize * dpr;
      canvas.height = cssSize * dpr;
    }

    const renderFrame = (now: number) => {
      const look = lookRef.current;
      look.x += (look.targetX - look.x) * (reduced ? 1 : 0.18);
      look.y += (look.targetY - look.y) * (reduced ? 1 : 0.18);
      const elapsedHop = hopAtRef.current ? (now - hopAtRef.current) / 450 : 1;
      const hop = elapsedHop >= 0 && elapsedHop < 1 ? elapsedHop : 0;
      if (elapsedHop >= 1) hopAtRef.current = 0;

      drawTiiPet(ctx, canvas.width, {
        mood,
        time: now / 1000,
        lookX: look.x,
        lookY: look.y,
        hovered: look.hovered,
        hop,
        reduced,
      });
    };

    renderFrame(performance.now());
    if (reduced) return;

    let raf = 0;
    const tick = (now: number) => {
      renderFrame(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mood, reduced]);

  const open = (sessionId?: string) =>
    void call("desktop_pet_open", { sessionId: sessionId ?? null }).catch((e) =>
      setError(errorMessage(e, petMoveFailed)),
    );

  return (
    <div className="desktop-pet">
      <div className="pet-toolbar">
        <Pressable aria-label={t("Open T2E", "T2E 열기")} onClick={() => open()}>
          ↗
        </Pressable>
        <Pressable
          aria-label={t("Close the desktop pet", "데스크톱 펫 닫기")}
          onClick={() =>
            void call("desktop_pet_close").catch((e) => setError(errorMessage(e, petMoveFailed)))
          }
        >
          ×
        </Pressable>
      </div>
      {first ? (
        <Pressable className="pet-bubble" aria-live="polite" onClick={() => open(first.sessionId)}>
          {asks.length > 1 ? (
            t("{count} waiting for review", "확인 대기 {count}건", { count: asks.length })
          ) : (
            <>
              <b>{t("Needs your review", "확인이 필요해요")}</b>
              <span>{first.title}</span>
            </>
          )}
        </Pressable>
      ) : (
        <div className="pet-bubble-space" aria-hidden="true" />
      )}
      <div
        className="pet-drag"
        aria-label={t("Drag Tii to move", "티이를 드래그해서 이동")}
        onPointerEnter={() => {
          lookRef.current.hovered = true;
        }}
        onPointerLeave={() => {
          lookRef.current.hovered = false;
          lookRef.current.targetX = 0;
          lookRef.current.targetY = 0;
        }}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
          lookRef.current.targetX = Math.max(-1, Math.min(1, nx));
          lookRef.current.targetY = Math.max(-1, Math.min(1, ny));
        }}
        onPointerDown={(e) => {
          if (e.button === 0) {
            hopAtRef.current = performance.now();
            void call("desktop_pet_drag").catch((err) =>
              setError(errorMessage(err, petMoveFailed)),
            );
          }
        }}
      >
        <canvas
          ref={canvasRef}
          className="pet-canvas"
          width={144}
          height={144}
          data-mood={mood}
          role="img"
          aria-label={t("Tii", "티이")}
        />
      </div>
      <Pressable className="pet-caption" onClick={() => open()}>
        {workingCaption(t, working)}
      </Pressable>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
