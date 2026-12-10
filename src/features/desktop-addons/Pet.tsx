import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import brand from "../../../src-tauri/icons/icon.png";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import "./pet.css";
export type Destination = { id: string; title: string; org: string; space: string };
type Snapshot = { language: string; enabled: boolean; working: number; waiting: Destination[] };
function usePet() {
  const [state, set] = useState<Snapshot | null>(null);
  const [error, fail] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(() => {
    const id = ++revision.current;
    void invoke<Snapshot>("pet_status")
      .then((value) => {
        if (id === revision.current) {
          set(value);
          fail("");
        }
      })
      .catch((e) => {
        if (id === revision.current) {
          set(null);
          fail(String(e));
        }
      });
  }, []);
  useJobUpdates(refresh);
  useEffect(() => {
    refresh();
    const w = window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } };
    const stop =
      typeof w.__TAURI_INTERNALS__?.transformCallback === "function"
        ? listen("t2e:pet-update", refresh).catch(() => undefined)
        : undefined;
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    const privacy =
      typeof BroadcastChannel === "undefined"
        ? undefined
        : new BroadcastChannel("t2e.preferences-changes");
    if (privacy)
      privacy.onmessage = () => {
        set(null);
        refresh();
      };
    return () => {
      revision.current++;
      void stop?.then((unsub) => unsub?.());
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      privacy?.close();
    };
  }, [refresh]);
  return { state, error, refresh, fail };
}
export function PetControls() {
  const { state, error, refresh, fail } = usePet();
  const [busy, setBusy] = useState(false);
  const ko = state?.language === "ko";
  return (
    <section>
      {state && (
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await attempt(
              async () => {
                await invoke("pet_set", { enabled: !state.enabled });
                refresh();
              },
              async (e) => {
                fail(String(e));
              },
              async () => {
                setBusy(false);
              },
            );
          }}
        >
          {state.enabled
            ? ko
              ? "펫 창 닫기"
              : "Hide pet window"
            : ko
              ? "펫 창 열기"
              : "Show pet window"}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function PetWindow() {
  const { state, error, fail } = usePet();
  const ko = state?.language === "ko";
  const first = state?.waiting[0];
  return (
    <main className="pet-window" aria-label={ko ? "데스크톱 펫" : "Desktop pet"}>
      {first && (
        <Button
          className="pet-bubble"
          onClick={() =>
            void invoke("pet_open", { thread: first.id }).catch((e) => fail(String(e)))
          }
        >
          {ko ? "확인 대기" : "Review needed"} · {first.title}
        </Button>
      )}
      <button
        type="button"
        className="pet-drag"
        aria-label={ko ? "펫 끌어 옮기기" : "Drag pet"}
        onPointerDown={(event) => {
          if (event.button === 0) void invoke("pet_drag").catch((e) => fail(String(e)));
        }}
      >
        <span className="pet-head">
          <i />
          <i />
        </span>
        <span className="pet-body">
          <img alt="" src={brand} />
        </span>
      </button>
      {state && (
        <output>
          {ko ? "실행 중" : "Running tasks"} · {state.working}
        </output>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
