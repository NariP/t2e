import type { Provider } from "@/lib/providers";
import type { RunnerProfile } from "@/lib/runner-profiles";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import "./custom-provider-registry.css";

export function resolveEffectiveProfile({
  profiles,
  globalDefaultId,
  pinnedProfileId,
}: {
  profiles: RunnerProfile[];
  globalDefaultId?: string | null;
  pinnedProfileId?: string | null;
}): {
  source: "pinned" | "global" | "fallback";
  effectiveProfile: RunnerProfile | null;
} {
  if (pinnedProfileId) {
    const pinned = profiles.find((item) => item.id === pinnedProfileId);
    if (pinned) return { source: "pinned", effectiveProfile: pinned };
  }
  if (globalDefaultId) {
    const globalMatch = profiles.find((item) => item.id === globalDefaultId);
    if (globalMatch) return { source: "global", effectiveProfile: globalMatch };
  }
  const fallback = profiles.find((item) => item.isActive) ?? profiles[0] ?? null;
  return { source: "fallback", effectiveProfile: fallback };
}

function formatProfileOption(profile: RunnerProfile): string {
  const hint = profile.accountHint ? ` (${profile.accountHint})` : "";
  const status = profile.connected ? "" : " · 로그인 필요";
  return `${profile.label}${hint}${status}`;
}

export function MultiProfileSwitcher({
  runner,
  profiles,
  globalDefaultId,
  pinnedProfileId,
  scopeKind = "session",
  runningCount = 0,
  disabled = false,
  onSelectGlobal,
  onSelectPinned,
}: {
  runner: Provider;
  profiles: RunnerProfile[];
  globalDefaultId?: string | null;
  pinnedProfileId?: string | null;
  scopeKind?: "bot" | "session";
  runningCount?: number;
  disabled?: boolean;
  onSelectGlobal?: (profileId: string) => void;
  onSelectPinned?: (profileId: string | null) => void;
}) {
  if (!profiles.length) return null;

  const resolution = resolveEffectiveProfile({ profiles, globalDefaultId, pinnedProfileId });
  const pinnedLabel = scopeKind === "bot" ? "봇 고정 프로필" : "세션 고정 프로필";
  const effectiveLabel = resolution.effectiveProfile ? resolution.effectiveProfile.label : "미선택";
  const sourceLabel = resolution.source === "pinned" ? "고정 적용" : "전역 기본";

  return (
    <section className="multi-profile-switcher" aria-label={`${runner} 멀티 프로필 전환`}>
      <div className="multi-profile-row">
        <div className="multi-profile-field">
          <span>전역 기본 프로필</span>
          <Select
            label={`${runner} 전역 기본 프로필`}
            value={globalDefaultId ?? resolution.effectiveProfile?.id ?? profiles[0]?.id ?? ""}
            disabled={disabled || !onSelectGlobal}
            onValueChange={(value) => onSelectGlobal?.(value)}
            options={profiles.map((item) => ({
              value: item.id,
              label: formatProfileOption(item),
            }))}
          />
        </div>

        {onSelectPinned && (
          <div className="multi-profile-field">
            <span>{pinnedLabel}</span>
            <Select
              label={`${runner} ${pinnedLabel}`}
              value={pinnedProfileId ?? ""}
              disabled={disabled}
              onValueChange={(value) => onSelectPinned(value || null)}
              options={[
                { value: "", label: "전역 기본 따름" },
                ...profiles.map((item) => ({
                  value: item.id,
                  label: formatProfileOption(item),
                })),
              ]}
            />
          </div>
        )}
      </div>

      <div className="multi-profile-footer">
        <StatusBadge tone={resolution.source === "pinned" ? "info" : "neutral"}>
          {sourceLabel}: {effectiveLabel}
        </StatusBadge>
        <span>
          전역 기본 프로필 변경은 새 실행부터 적용되며, 실행 중인 세션({runningCount}개)은 중단되지
          않아요.
        </span>
      </div>
    </section>
  );
}
