import { createContext, useContext } from "react";

export type Language = "en" | "ko";
export const OrganizationLanguage = createContext<Language | null>(null);
const english = (en: string, _ko: string) => en;
const korean = (_en: string, ko: string) => ko;

export function useText() {
  const selected =
    useContext(OrganizationLanguage) ??
    (typeof document === "undefined" ? "en" : document.documentElement.lang);
  return selected === "ko" ? korean : english;
}
