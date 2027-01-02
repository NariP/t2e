import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import { type Text, currentText } from "@/lib/translation";
import { useSyncExternalStore } from "react";

export type Language = "en" | "ko";
export type { Text, Values } from "@/lib/translation";

export function useDisplayLanguage(): Language {
  return useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
}

export function useText(): Text {
  return useSyncExternalStore(watchDisplayLanguage, currentText, currentText);
}
