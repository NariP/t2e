import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { displayProfileMeta, useRunnerProfiles } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import "@/usage-status.css";

type LimitWindow = {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
};
type Snapshot = {
  limitName?: string;
  primary?: LimitWindow | null;
  secondary?: LimitWindow | null;
};
type Limits = {
  profileId?: string;
  profileLabel?: string;
  accountHint?: string;
  rateLimits?: Snapshot;
  rateLimitsByLimitId?: Record<string, Snapshot>;
};

function getBuckets(data: Limits | null, provider: Provider): [string, Snapshot][] {
  if (data?.rateLimitsByLimitId) return Object.entries(data.rateLimitsByLimitId);
  if (data?.rateLimits) return [[provider, data.rateLimits]];
  return [];
}

function windowLabel(minutes: number | null) {
  if (!minutes) return "구독 한도";
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}일`;
  return `${Math.round(minutes / 60)}시간`;
}

function isValidWindow(w: LimitWindow | null | undefined): w is LimitWindow {
  return !!w && typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent);
}

function emptyLimitsMessage(busy: boolean) {
  if (busy) return "사용량을 확인하고 있어요.";
  if (nativeWorkspace) return "조회된 구독 한도가 없어요.";
  return "Mac 앱에서 구독 사용량을 확인할 수 있어요.";
}
function LimitCard({ provider }: { provider: Provider }) {
  const t = useText();
  const [data, setData] = useState<Limits | null>(null);
  const [busy, setBusy] = useState<boolean>(nativeWorkspace);
  const [error, setError] = useState("");
  const { status: profilesStatus } = useRunnerProfiles();
  const hide = useHide();
  const providerProfiles = profilesStatus?.providers?.[provider] ?? null;
  const activeProfile =
    providerProfiles?.profiles?.find(
      (item) => item.id === providerProfiles.activeProfileId || item.isActive,
    ) ?? null;
  const activeDisplay = activeProfile ? displayProfileMeta(activeProfile, hide, t) : null;
  const name = providerName(provider, true);
  const load = useCallback(
    () =>
      attempt(
        async () => {
          setData(await call("subscription_limits", { provider }));
        },
        (e) => {
          setError(errorMessage(e, "구독 한도를 불러오지 못했어요."));
        },
        () => {
          setBusy(false);
        },
      ),
    [provider],
  );
  async function refresh() {
    setBusy(true);
    setError("");
    await load();
  }
  const [shown, setShown] = useState(provider);
  if (shown !== provider) {
    setShown(provider);
    if (nativeWorkspace) {
      setBusy(true);
      setError("");
    }
  }
  useEffect(() => {
    if (nativeWorkspace) void load();
  }, [load]);
  signals.runnerProfilesChange.useOn(() => {
    if (nativeWorkspace) ignoreOptional(load());
  });
  useHostEvent("t2e:runner-profiles-changed", () => {
    if (nativeWorkspace) ignoreOptional(load());
  });
  const profileLabel = activeDisplay?.masked
    ? activeDisplay.label
    : activeDisplay?.label || data?.profileLabel || "";
  const accountHint = activeDisplay?.masked
    ? ""
    : activeDisplay?.accountHint || data?.accountHint || "";
  const accountText = profileLabel
    ? `프로필: ${profileLabel}${accountHint ? ` (${accountHint})` : ""}`
    : "티투이 전용 구독 프로필";
  const buckets = getBuckets(data, provider);
  return (
    <section className="subscription-card" aria-label={`${name} 구독 사용량`}>
      <header className="subscription-card-heading">
        <h3 className="icon-label">
          <AgentMark provider={provider} />
          {name}
        </h3>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`${name} 사용량 새로고침`}
          disabled={!nativeWorkspace || busy}
          onClick={() => void refresh()}
        >
          <RefreshCw className={busy ? "quota-refreshing" : undefined} />
        </Button>
      </header>
      <p className="subscription-account-note">{accountText}</p>
      <ErrorLine>{error}</ErrorLine>
      <div className="quota-buckets">
        {buckets.map(([key, b]) => {
          const label = b.limitName || key;
          const showLabel = ![provider, name.toLowerCase()].includes(label.toLowerCase());
          return (
            <div className="quota-bucket" key={key}>
              {showLabel && <h4>{label}</h4>}
              {[b.primary, b.secondary].filter(isValidWindow).map((w) => {
                const used = Math.max(0, Math.min(100, w.usedPercent));
                const windowName = windowLabel(w.windowDurationMins);
                return (
                  <div className="quota-window" key={windowName}>
                    <div className="quota-window-heading">
                      <span>{windowName}</span>
                      <strong>{(100 - used).toFixed(0)}% 남음</strong>
                    </div>
                    <progress
                      max={100}
                      value={used}
                      aria-label={`${name} ${label} ${windowName} 사용률`}
                    />
                    <div className="quota-window-meta">
                      <span>{used.toFixed(0)}% 사용</span>
                      <span>
                        {typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt)
                          ? `${formatDateTime(w.resetsAt * 1000, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })} 초기화`
                          : "초기화 시각 미제공"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {!buckets.length && (
        <output className="subscription-empty">{emptyLimitsMessage(busy)}</output>
      )}
    </section>
  );
}
export function SubscriptionLimits() {
  return (
    <section className="subscription-section">
      <h2>구독 사용량</h2>
      <div className="subscription-limits">
        {PROVIDERS.map((p) => (
          <LimitCard key={p} provider={p} />
        ))}
      </div>
    </section>
  );
}
