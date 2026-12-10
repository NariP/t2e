import { signals } from "@/lib/signals";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { readProfileSection, writeProfileSection } from "../bridge/profile";
import {
  type ChromeProfile,
  type GuideState,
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
  candidates: () => native<ChromeProfile[]>("onboarding_candidates"),
  pairStart: (organizationId, profileId) =>
    native<PairTicket>("chrome_pair_start", { organizationId, profileId }),
  pairStatus: (organizationId, profileId) =>
    native<PairStatus>("chrome_pair_status", { organizationId, profileId }),
  pairRevoke: (organizationId, profileId) =>
    native<void>("chrome_pair_revoke", { organizationId, profileId }),
});
