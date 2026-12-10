import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useVisibleInterval } from "@/lib/use-event";
import { call } from "@/lib/workspace";
import { useEffect, useRef, useState } from "react";
import { Pressable } from "./ui/rows";
import "./desktop-pet.css";
type Waiting = { sessionId: string; title: string; botId?: string | null; org?: string | null };
type PetState = { motion: string; working: number; waiting?: Waiting[] };
export function DesktopPet() {
  const [motion, setMotion] = useState("idle");
  const [working, setWorking] = useState(0);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [error, setError] = useState("");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const inflight = useRef(false);
  const hide = useHide();
  useEffect(() => {
    document.documentElement.classList.add("pet-window");
    return () => document.documentElement.classList.remove("pet-window");
  }, []);
  useVisibleInterval(() => {
    if (inflight.current) return;
    inflight.current = true;
    void attempt(
      async () => {
        const state = await call<PetState>("desktop_pet_state");
        setMotion(state.motion);
        setWorking(state.working);
        setWaiting(state.waiting ?? []);
      },
      () => {
        setMotion("idle");
      },
      () => {
        inflight.current = false;
      },
    );
  }, 2000);
  const asks = waiting.filter(
    (item) =>
      !(
        hide.on &&
        ((item.org && hide.orgs.includes(item.org)) ||
          (item.botId && hide.bots.includes(item.botId)))
      ),
  );
  const first = asks[0];
  const open = (sessionId?: string) =>
    void call("desktop_pet_open", { sessionId: sessionId ?? null }).catch((e) =>
      setError(errorMessage(e, "데스크톱 펫을 움직이지 못했어요.")),
    );
  return (
    <div className="desktop-pet">
      <div className="pet-toolbar">
        <Pressable aria-label="T2E 열기" onClick={() => open()}>
          ↗
        </Pressable>
        <Pressable
          aria-label="티투이 펫 닫기"
          onClick={() =>
            void call("desktop_pet_close").catch((e) =>
              setError(errorMessage(e, "데스크톱 펫을 움직이지 못했어요.")),
            )
          }
        >
          ×
        </Pressable>
      </div>
      {first ? (
        <Pressable className="pet-bubble" aria-live="polite" onClick={() => open(first.sessionId)}>
          {asks.length > 1 ? (
            `확인 대기 ${asks.length}건`
          ) : (
            <>
              <b>확인이 필요해요</b>
              <span>{first.title}</span>
            </>
          )}
        </Pressable>
      ) : (
        <div className="pet-bubble-space" aria-hidden="true" />
      )}
      <div
        className="pet-drag"
        aria-label="티투이를 드래그해서 이동"
        onPointerDown={(e) => {
          if (e.button === 0)
            void call("desktop_pet_drag").catch((e) =>
              setError(errorMessage(e, "데스크톱 펫을 움직이지 못했어요.")),
            );
        }}
      >
        <img
          draggable={false}
          src={`/brand/motion/t2e-${first ? "talk" : motion}-${reduced ? "still" : "loop"}.webp`}
          alt="T2E"
          width={144}
          height={144}
        />
      </div>
      <Pressable className="pet-caption" onClick={() => open()}>
        {working ? `${working}개 작업 중` : "T2E"}
      </Pressable>
      {error && (
        <span role="alert" data-inline="small">
          {error}
        </span>
      )}
    </div>
  );
}
