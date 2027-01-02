import type { Text } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { ignoreOptional, isMissingCommand, optionalRead } from "@/lib/error-text";
import { type HideSettings, hidesOrg } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import type { Provider } from "@/lib/providers";
import { publishOnSuccess, signals } from "@/lib/signals";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

export type RunnerProfile = {
  id: string;
  runner: Provider;
  label: string;
  accountHint: string;
  orgId: string | null;
  isActive: boolean;
  connected: boolean;
};

export function isHiddenProfile(
  profile: Pick<RunnerProfile, "orgId">,
  hide: HideSettings,
): boolean {
  return hidesOrg(hide, profile.orgId);
}

export function filterVisibleProfiles(
  profiles: RunnerProfile[],
  hide: HideSettings,
): RunnerProfile[] {
  if (!hide.on) return profiles;
  return profiles.filter((p) => p.isActive || !isHiddenProfile(p, hide));
}

export function displayProfileMeta(
  profile: Pick<RunnerProfile, "label" | "accountHint" | "orgId">,
  hide: HideSettings,
  t: Text,
): { label: string; accountHint: string; orgId: string | null; masked: boolean } {
  const masked = isHiddenProfile(profile, hide);
  return {
    label: masked ? t("Profile", "프로필") : profile.label,
    accountHint: masked ? "" : profile.accountHint,
    orgId: masked ? null : profile.orgId,
    masked,
  };
}

export type ProviderProfilesState = {
  installed: boolean;
  activeProfileId: string;
  profiles: RunnerProfile[];
};

export type RunnerProfilesStatus = {
  nodeFound: boolean;
  providers: Record<Provider, ProviderProfilesState>;
};

export function resolveEffectiveProfile<T extends Pick<RunnerProfile, "id" | "isActive">>({
  profiles,
  globalDefaultId,
  pinnedProfileId,
}: {
  profiles: T[];
  globalDefaultId?: string | null;
  pinnedProfileId?: string | null;
}): {
  source: "pinned" | "global" | "fallback";
  effectiveProfile: T | null;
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

export function runnerProfileSelection(
  state: ProviderProfilesState | undefined,
  hide: HideSettings,
  pinnedProfileId?: string | null,
) {
  const profiles = filterVisibleProfiles(state?.profiles ?? [], hide);
  const globalDefaultId = state?.activeProfileId;
  const { effectiveProfile, source } = resolveEffectiveProfile({
    profiles,
    globalDefaultId,
    pinnedProfileId,
  });
  return { profiles, effectiveProfile, pinned: source === "pinned" };
}

export type LoginStart = {
  id: string | null;
  state: string;
};

function callProfile<T>(command: string, args: Record<string, unknown>) {
  return publishOnSuccess(command, args, invoke<T>(command, args));
}

let cachedStatus: RunnerProfilesStatus | null = null;

export async function fetchRunnerProfilesStatus(): Promise<RunnerProfilesStatus | null> {
  if (!isTauri()) return null;
  const next = await optionalRead(
    () => invoke<RunnerProfilesStatus>("runner_profiles_status"),
    null,
  );
  if (next) cachedStatus = next;
  return next;
}

export function createRunnerProfile(input: {
  runner: Provider;
  label: string;
  orgId?: string | null;
  activate?: boolean;
}): Promise<RunnerProfile> {
  return callProfile<RunnerProfile>("runner_profile_create", {
    runner: input.runner,
    label: input.label,
    orgId: input.orgId ?? null,
    activate: input.activate ?? false,
  });
}

export function activateRunnerProfile(input: {
  runner: Provider;
  profileId: string;
}): Promise<RunnerProfile> {
  return callProfile<RunnerProfile>("runner_profile_activate", {
    runner: input.runner,
    profileId: input.profileId,
  });
}

export function updateRunnerProfile(input: {
  profileId: string;
  label: string;
  orgId?: string | null;
}): Promise<RunnerProfile> {
  return callProfile<RunnerProfile>("runner_profile_update", {
    profileId: input.profileId,
    label: input.label,
    orgId: input.orgId ?? null,
  });
}

export function logoutRunnerProfile(profileId: string): Promise<void> {
  return callProfile<void>("runner_profile_logout", { profileId });
}

export function deleteRunnerProfile(profileId: string): Promise<RunnerProfile> {
  return callProfile<RunnerProfile>("runner_profile_delete", { profileId });
}

export async function startProfileLogin(input: {
  runner: Provider;
  profileId?: string;
}): Promise<LoginStart> {
  return attempt(
    () =>
      invoke<LoginStart>("onboarding_login_start", {
        runner: input.runner,
        profileId: input.profileId ?? null,
      }),
    async (error) => {
      if (isMissingCommand(error, "onboarding_login_start")) {
        await invoke<void>("onboarding_connect", {
          runner: input.runner,
          profileId: input.profileId ?? null,
        });
        return { id: null, state: "succeeded" } satisfies LoginStart;
      }
      throw error;
    },
  );
}

export function submitProfileLoginCode(id: string, code: string) {
  return invoke<void>("onboarding_login_submit_code", { id, code });
}

export function cancelProfileLogin(id: string) {
  return invoke<void>("onboarding_login_cancel", { id });
}

let statusRead: Promise<RunnerProfilesStatus | null> | undefined;

function readSharedStatus() {
  if (!statusRead) {
    statusRead = fetchRunnerProfilesStatus();
    queueMicrotask(() => {
      statusRead = undefined;
    });
  }
  return statusRead;
}

export function useRunnerProfiles() {
  const [status, setStatus] = useState<RunnerProfilesStatus | null>(() => cachedStatus);
  const refresh = useCallback(async () => {
    const next = await readSharedStatus();
    setStatus(next);
    return next;
  }, []);
  useEffect(() => {
    let live = true;
    if (isTauri()) {
      ignoreOptional(
        readSharedStatus().then((next) => {
          if (live) setStatus(next);
        }),
      );
    }
    return () => {
      live = false;
    };
  }, []);
  signals.runnerProfilesChange.useOn(() => {
    ignoreOptional(refresh());
  });
  signals.guideChange.useOn(() => {
    ignoreOptional(refresh());
  });
  useHostEvent("t2e:runner-profiles-changed", () => {
    ignoreOptional(refresh());
  });
  return { status, refresh };
}
