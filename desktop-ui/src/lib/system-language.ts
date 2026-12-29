export type SystemLanguage = "en" | "ko";

export const systemLanguage = (reported?: string): SystemLanguage =>
  reported?.toLowerCase().startsWith("ko") ? "ko" : "en";

export const startingLanguage = (served: string | undefined, reported?: string): SystemLanguage =>
  served === "en" || served === "ko" ? served : systemLanguage(reported);

let started = false;
export function startInSystemLanguage() {
  if (started || typeof document === "undefined") return;
  started = true;
  const page = document.documentElement;
  if (page.dataset.packDigest) return;
  page.lang = startingLanguage(page.dataset.displayLanguage, navigator.language);
}
