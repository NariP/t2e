import { invoke, isTauri } from "@tauri-apps/api/core";

function storageKey(section: string) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(section)) throw new Error("Invalid profile section");
  return `t2e.profile.${section}`;
}

export async function readProfileSection<T>(section: string): Promise<T | null> {
  const key = storageKey(section);
  if (isTauri()) return invoke<T | null>("read_profile_section", { section });
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

export async function writeProfileSection<T>(section: string, value: T): Promise<void> {
  const key = storageKey(section);
  if (isTauri()) return invoke("write_profile_section", { section, value });
  window.localStorage.setItem(key, JSON.stringify(value));
}
