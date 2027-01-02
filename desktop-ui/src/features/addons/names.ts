import type { Language } from "../organizations/language";

export type Names = Partial<Record<string, string>>;

export const addonName = (manifest: { name: string; names?: Names }, language: Language) =>
  manifest.names?.[language] ?? manifest.name;

export const addonTitle = (entry: { title: string; titles?: Names }, language: Language) =>
  entry.titles?.[language] ?? entry.title;
