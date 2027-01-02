import { invoke } from "@tauri-apps/api/core";
import { displayPackCode, optionalRead, setDisplayLanguage } from "./error-text";
import type { LanguagePack } from "./ipc.generated";

type Choice = { language?: string | null; languagePack?: string | null };
let pending: { code: string; done: Promise<void> } | undefined;

export async function applyProfileLanguage(choice?: Choice | null, force = false) {
  const code = choice?.languagePack;
  if (!code) {
    pending = undefined;
    if (choice?.language === "en" || choice?.language === "ko") setDisplayLanguage(choice.language);
    return;
  }
  if (pending?.code === code) return pending.done;
  pending = undefined;
  if (!force && displayPackCode() === code) return;
  const done = optionalRead(invoke<LanguagePack | null>("read_language_pack"), null).then(
    (pack) => {
      if (pending?.done !== done) return;
      pending = undefined;
      setDisplayLanguage("en", pack?.code === code ? pack : null);
    },
  );
  pending = { code, done };
  return done;
}
