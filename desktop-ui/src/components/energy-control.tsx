import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useVisibleInterval } from "@/lib/use-event";
import { call, nativeWorkspace, poll } from "@/lib/workspace";
import { Candy } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
type Mode = "off" | "mac" | "display";
type PowerView = {
  settings: { duringWork: boolean; window: { start: number; end: number } | null };
  manual: Mode;
  active: Mode;
  localJobs: number;
  error: string | null;
};
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const names: Record<Mode, string> = {
  off: "잠자기 방지 꺼짐",
  mac: "Mac만 깨워두는 중",
  display: "Mac과 화면을 켜두는 중",
};
const choices: { label: string; mode: Mode; hour: boolean }[] = [
  { label: "Mac만 깨우기", mode: "mac", hour: false },
  { label: "화면도 켜두기", mode: "display", hour: false },
  { label: "끄기", mode: "off", hour: false },
];
const timed: { label: string; mode: Mode; hour: boolean }[] = [
  { label: "Mac만 1시간", mode: "mac", hour: true },
  { label: "화면도 1시간", mode: "display", hour: true },
];
function getPowerLabel(state: PowerView | null) {
  if (state) return names[state.active];
  return nativeWorkspace ? "상태 확인 중…" : "Mac 앱에서 제어할 수 있어요";
}

export function EnergyControl() {
  const [state, setState] = useState<PowerView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    await attempt(
      async () => {
        setState(await poll<PowerView>("sleep_settings", {}));
        setError("");
      },
      (e) => {
        setError(errorMessage(e, "잠자기 방지 설정을 바꾸지 못했어요."));
      },
    );
  };
  useVisibleInterval(() => void refresh(), 10000, { on: nativeWorkspace });
  async function choose(mode: Mode, hour: boolean) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setState(await call<PowerView>("sleep_manual", { mode, hour }));
      },
      (e) => {
        setError(errorMessage(e, "잠자기 방지 설정을 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <section className="energy-control">
      <h3>잠자기 방지</h3>
      <output>{getPowerLabel(state)}</output>
      {state && state.localJobs > 0 && (
        <p className="energy-detail">실행 중인 작업 {state.localJobs}개 · 끝날 때까지 깨워 둬요</p>
      )}
      {state && (
        <dl className="energy-detail" aria-label="자동 잠자기 방지">
          <div>
            <dt>작업 중</dt>
            <dd>{state.settings.duringWork ? "켜짐" : "꺼짐"}</dd>
          </div>
          <div>
            <dt>매일</dt>
            <dd>
              {state.settings.window
                ? `${clock(state.settings.window.start)}~${clock(state.settings.window.end)}`
                : "꺼짐"}
            </dd>
          </div>
        </dl>
      )}
      <div className="energy-modes">
        {choices.map((c) => (
          <Button
            key={c.label}
            variant="outline"
            disabled={busy || !nativeWorkspace}
            aria-pressed={state?.manual === c.mode}
            onClick={() => void choose(c.mode, c.hour)}
          >
            {c.label}
          </Button>
        ))}
      </div>
      <div className="energy-timers">
        {timed.map((c) => (
          <Button
            key={c.label}
            variant="ghost"
            disabled={busy || !nativeWorkspace}
            onClick={() => void choose(c.mode, c.hour)}
          >
            {c.label}
          </Button>
        ))}
      </div>
      <p className="energy-detail">
        자동 잠자기를 방지해요. 덮개 닫기·직접 잠자기·전원 종료까지 막지는 않아요.
      </p>
      {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
    </section>
  );
}
export function EnergyPopover() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="energy-trigger"
          aria-label="잠자기 방지"
          title="잠자기 방지"
        >
          <Candy size={18} strokeWidth={1.6} />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="energy-popover" align="end" sideOffset={12} collisionPadding={12}>
        <EnergyControl />
      </PopoverContent>
    </Popover>
  );
}
