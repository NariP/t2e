import { readProfileSection, writeProfileSection } from "../../bridge/profile";
import { liveStore } from "./live-store";
import { type Preferences, applyPreferenceCommand, defaults, readPreferences } from "./preferences";
import { makeSectionRepository } from "./repository";

const name = "preferences";
const repo = makeSectionRepository(
  { read: () => readProfileSection(name), write: (p: Preferences) => writeProfileSection(name, p) },
  readPreferences,
  (work) => (navigator.locks ? navigator.locks.request("t2e.preferences", work) : work()),
);
export const preferencesStore = liveStore(repo, "t2e.preferences-changes");
export const usePreferences = preferencesStore.useValue;
export const updatePreferences = preferencesStore.update;
export const loadPreferences = repo.read;
const initial = defaults().privacy;
export function usePrivacy() {
  return usePreferences().value?.privacy ?? initial;
}
export async function handlePreferenceChat(message: string) {
  if (!applyPreferenceCommand(defaults(), message)) return null;
  let answer: string | null = null;
  await updatePreferences((s) => {
    const command = applyPreferenceCommand(s, message);
    if (!command) return s;
    answer = command.text;
    return command.state;
  });
  return answer;
}
