import { signals } from "@/lib/signals";
import { createContext, useContext, useMemo } from "react";
import { readProfileSection, writeProfileSection } from "../bridge/profile";
import { type Directory, setCurrent } from "./policy";
import { makeRepository } from "./repository";

import { liveStore } from "./live-store";
import { visibleDirectory } from "./preferences";
import { handlePreferenceChat, loadPreferences, usePreferences } from "./preferences-store";

const section = "organizations";
const repo = makeRepository(
  {
    read: () => readProfileSection<Directory>(section),
    write: (directory) => writeProfileSection(section, directory),
  },
  (work) => (navigator.locks ? navigator.locks.request("t2e.organizations", work) : work()),
);

export const readDirectory = repo.read;
export const directoryStore = liveStore(repo, "t2e.organization-changes");
export const updateDirectory = directoryStore.update;
if (typeof window !== "undefined") {
  signals.profileSync.on(() => {
    void directoryStore.reload();
  });
}
export const PanelOrganization = createContext<string | null | undefined>(undefined);
export function useDirectory() {
  const scope = useContext(PanelOrganization);
  const raw = directoryStore.useValue();
  const prefs = usePreferences();
  const directory = useMemo(() => {
    if (!raw.value || !prefs.value) return null;
    const visible = visibleDirectory(raw.value, prefs.value.privacy);
    if (scope === undefined) return visible;
    return {
      ...visible,
      current: visible.organizations.some((o) => o.id === scope) ? scope : null,
    };
  }, [raw.value, prefs.value, scope]);
  return { directory, error: raw.error ?? prefs.error };
}

export function selectOrganization(org: string | null) {
  return updateDirectory((s) => setCurrent(s, org));
}

export async function handleOrganizationChat(message: string) {
  const { organizationCommand } = await import("./chat");
  const prefReply = await handlePreferenceChat(message);
  if (prefReply !== null) return prefReply;
  const privacy = (await loadPreferences()).privacy;
  const original = await readDirectory();
  const shown = visibleDirectory(original, privacy);
  const candidate = organizationCommand(shown, message);
  if (!candidate) return null;
  if (candidate.state === shown) return candidate.text;
  let answer = "";
  await updateDirectory((s) => {
    const command = organizationCommand(s, message);
    if (!command) return s;
    answer = command.text;
    return command.state;
  });
  return answer;
}
