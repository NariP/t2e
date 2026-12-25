export type SystemLanguage = "en" | "ko";

export const systemLanguage = (reported?: string): SystemLanguage =>
  reported?.toLowerCase().startsWith("ko") ? "ko" : "en";

let started = false;
export function startInSystemLanguage() {
  if (started || typeof document === "undefined") return;
  started = true;
  document.documentElement.lang = systemLanguage(navigator.language);
}
