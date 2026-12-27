import { readProfileSection, writeProfileSection } from "../bridge/profile";
import { liveStore } from "./live-store";
import { type Preferences, readPreferences } from "./preferences";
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
