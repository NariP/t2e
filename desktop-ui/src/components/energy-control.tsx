import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useAction } from "@/lib/use-action";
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
const names = (t: Text): Record<Mode, string> => ({
  off: t("Keep awake is off", "잠자기 방지 꺼짐"),
  mac: t("Keeping the Mac awake", "Mac만 깨워두는 중"),
  display: t("Keeping the Mac and display on", "Mac과 화면을 켜두는 중"),
});
type Choice = { label: string; mode: Mode; hour: boolean };
const choices = (t: Text): Choice[] => [
  { label: t("Keep Mac awake", "Mac만 깨우기"), mode: "mac", hour: false },
  { label: t("Keep display on too", "화면도 켜두기"), mode: "display", hour: false },
  { label: t("Turn off", "끄기"), mode: "off", hour: false },
];
const timed = (t: Text): Choice[] => [
  { label: t("Mac for 1 hour", "Mac만 1시간"), mode: "mac", hour: true },
  { label: t("Display for 1 hour", "화면도 1시간"), mode: "display", hour: true },
];
function getPowerLabel(t: Text, state: PowerView | null) {
  if (state) return names(t)[state.active];
  return nativeWorkspace
    ? t("Checking status…", "상태 확인 중…")
    : t("You can control this in the Mac app", "Mac 앱에서 제어할 수 있어요");
}
const failedSleep = {
  en: "Could not change the keep awake setting.",
  ko: "잠자기 방지 설정을 바꾸지 못했어요.",
};

export function EnergyControl() {
  const t = useText();
  const [state, setState] = useState<PowerView | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  const refresh = async () => {
    await attempt(
      async () => {
        setState(await poll("sleep_settings", {}));
        setError("");
      },
      (e) => {
        setError(errorMessage(e, failedSleep));
      },
    );
  };
  useVisibleInterval(() => void refresh(), 10000, { on: nativeWorkspace });
  async function choose(mode: Mode, hour: boolean) {
    await execute(
      async () => {
        setState(await call("sleep_manual", { mode, hour }));
      },
      (e) => errorMessage(e, failedSleep),
    );
  }
  return (
    <section className="energy-control">
      <h3>{t("Keep awake", "잠자기 방지")}</h3>
      <output>{getPowerLabel(t, state)}</output>
      {state && state.localJobs > 0 && (
        <p className="energy-detail">
          {state.localJobs === 1
            ? t(
                "1 running task · Stays awake until it ends",
                "실행 중인 작업 {count}개 · 끝날 때까지 깨워 둬요",
                { count: state.localJobs },
              )
            : t(
                "{count} running tasks · Stays awake until they end",
                "실행 중인 작업 {count}개 · 끝날 때까지 깨워 둬요",
                { count: state.localJobs },
              )}
        </p>
      )}
      {state && (
        <dl className="energy-detail" aria-label={t("Automatic keep awake", "자동 잠자기 방지")}>
          <div>
            <dt>{t("Working", "작업 중")}</dt>
            <dd>{state.settings.duringWork ? t("On", "켜짐") : t("Off", "꺼짐")}</dd>
          </div>
          <div>
            <dt>{t("Daily", "매일")}</dt>
            <dd>
              {state.settings.window
                ? `${clock(state.settings.window.start)}~${clock(state.settings.window.end)}`
                : t("Off", "꺼짐")}
            </dd>
          </div>
        </dl>
      )}
      <div className="energy-modes">
        {choices(t).map((c) => (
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
        {timed(t).map((c) => (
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
        {t(
          "Prevents automatic sleep. It does not stop closing the lid, choosing sleep or shutting down.",
          "자동 잠자기를 방지해요. 덮개 닫기·직접 잠자기·전원 종료까지 막지는 않아요.",
        )}
      </p>
      {(error || state?.error) && <ErrorLine>{error || state?.error}</ErrorLine>}
    </section>
  );
}
export function EnergyPopover() {
  const t = useText();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="energy-trigger"
          aria-label={t("Keep awake", "잠자기 방지")}
          title={t("Keep awake", "잠자기 방지")}
        >
          <Candy />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="energy-popover" align="end" sideOffset={12} collisionPadding={12}>
        <EnergyControl />
      </PopoverContent>
    </Popover>
  );
}
