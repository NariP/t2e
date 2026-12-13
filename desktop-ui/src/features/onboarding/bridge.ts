import { attempt } from "@/lib/attempt";
import { isMissingCommand, optionalRead } from "@/lib/error-text";
import { fetchRunnerProfilesStatus } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { readProfileSection, writeProfileSection } from "../bridge/profile";
import {
  type ChromeProfile,
  type EnginesStatus,
  type GuideState,
  type LoginStart,
  type PairStatus,
  type PairTicket,
  createGuide,
} from "./model";

function native<T>(command: string, args?: Record<string, unknown>) {
  if (!isTauri())
    return Promise.reject(
      new Error("Open the T2E Mac app to connect a local account or Chrome profile."),
    );
  return invoke<T>(command, args);
}

export const guide = createGuide({
  read: () => readProfileSection<GuideState>("onboarding"),
  async write(next) {
    await writeProfileSection("onboarding", next);
    signals.guideChange.send();
  },
  login: (runner) => native<void>("onboarding_connect", { runner }),
  startLogin: (runner) =>
    attempt(
      () => native<LoginStart>("onboarding_login_start", { runner }),
      async (error) => {
        if (isMissingCommand(error, "onboarding_login_start")) {
          await native<void>("onboarding_connect", { runner });
          return { id: null, state: "succeeded" } satisfies LoginStart;
        }
        throw error;
      },
    ),
  submitCode: (id, code) => native<void>("onboarding_login_submit_code", { id, code }),
  cancelLogin: (id) => native<void>("onboarding_login_cancel", { id }),
  engines: () =>
    isTauri()
      ? optionalRead(() => invoke<EnginesStatus>("engines_status"), null)
      : Promise.resolve(null),
  runnerProfiles: fetchRunnerProfilesStatus,
  candidates: () => native<ChromeProfile[]>("onboarding_candidates"),
  pairStart: (organizationId, profileId) =>
    native<PairTicket>("chrome_pair_start", { organizationId, profileId }),
  pairStatus: (organizationId, profileId) =>
    native<PairStatus>("chrome_pair_status", { organizationId, profileId }),
  pairRevoke: (organizationId, profileId) =>
    native<void>("chrome_pair_revoke", { organizationId, profileId }),
});
