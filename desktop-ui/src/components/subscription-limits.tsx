import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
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

function windowLabel(t: Text, minutes: number | null) {
  if (!minutes) return t("Subscription limit", "구독 한도");
  if (minutes >= 1440) {
    const count = Math.round(minutes / 1440);
    return count === 1
      ? t("1 day", "{count}일", { count })
      : t("{count} days", "{count}일", { count });
  }
  const count = Math.round(minutes / 60);
  return count === 1
    ? t("1 hour", "{count}시간", { count })
    : t("{count} hours", "{count}시간", { count });
}

function isValidWindow(w: LimitWindow | null | undefined): w is LimitWindow {
  return !!w && typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent);
}

function emptyLimitsMessage(t: Text, busy: boolean) {
  if (busy) return t("Checking usage.", "사용량을 확인하고 있어요.");
  if (nativeWorkspace) return t("No subscription limits found.", "조회된 구독 한도가 없어요.");
  return t(
    "You can check subscription usage in the Mac app.",
    "Mac 앱에서 구독 사용량을 확인할 수 있어요.",
  );
}

function resetLabel(t: Text, resetsAt: number | null) {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt))
    return t("Reset time not provided", "초기화 시각 미제공");
  const time = formatDateTime(resetsAt * 1000, {
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return t("Resets {time}", "{time} 초기화", { time });
}

function accountLabel(t: Text, profileLabel: string, accountHint: string) {
  if (!profileLabel) return t("T2E subscription profile", "티투이 전용 구독 프로필");
  if (!accountHint) return t("Profile: {profile}", "프로필: {profile}", { profile: profileLabel });
  return t("Profile: {profile} ({account})", "프로필: {profile} ({account})", {
    profile: profileLabel,
    account: accountHint,
  });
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
          setError(
            errorMessage(e, {
              en: "Could not load subscription limits.",
              ko: "구독 한도를 불러오지 못했어요.",
            }),
          );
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
  const accountText = accountLabel(t, profileLabel, accountHint);
  const buckets = getBuckets(data, provider);
  return (
    <section
      className="subscription-card"
      aria-label={t("{name} subscription usage", "{name} 구독 사용량", { name })}
    >
      <header className="subscription-card-heading">
        <h3 className="icon-label">
          <AgentMark provider={provider} />
          {name}
        </h3>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Refresh {name} usage", "{name} 사용량 새로고침", { name })}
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
                const windowName = windowLabel(t, w.windowDurationMins);
                return (
                  <div className="quota-window" key={windowName}>
                    <div className="quota-window-heading">
                      <span>{windowName}</span>
                      <strong>
                        {t("{percent}% left", "{percent}% 남음", {
                          percent: (100 - used).toFixed(0),
                        })}
                      </strong>
                    </div>
                    <progress
                      max={100}
                      value={used}
                      aria-label={t(
                        "{name} {label} {window} usage",
                        "{name} {label} {window} 사용률",
                        {
                          name,
                          label,
                          window: windowName,
                        },
                      )}
                    />
                    <div className="quota-window-meta">
                      <span>
                        {t("{percent}% used", "{percent}% 사용", { percent: used.toFixed(0) })}
                      </span>
                      <span>{resetLabel(t, w.resetsAt)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {!buckets.length && (
        <output className="subscription-empty">{emptyLimitsMessage(t, busy)}</output>
      )}
    </section>
  );
}
export function SubscriptionLimits() {
  const t = useText();
  return (
    <section className="subscription-section">
      <h2>{t("Subscription usage", "구독 사용량")}</h2>
      <div className="subscription-limits">
        {PROVIDERS.map((p) => (
          <LimitCard key={p} provider={p} />
        ))}
      </div>
    </section>
  );
}
