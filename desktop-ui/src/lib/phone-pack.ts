import { displayLanguage, setDisplayLanguage } from "./error-text";
import type { LanguagePack } from "./ipc.generated";
import { readStoredJson, writeStoredJson } from "./stored";

type PackInfo = { code: string; digest: string };
type Screens = PackInfo & Pick<LanguagePack, "entries">;
const key = "t2e.phone.screenPack";
let cached: Screens | undefined;
let active: Screens | undefined;
const pending = new Map<string, Promise<Screens | null>>();

function stored(info: PackInfo) {
  const saved = cached ?? readStoredJson<Screens | null>(key, null);
  if (saved?.digest === info.digest && saved.code === info.code && saved.entries) {
    cached = saved;
    return saved;
  }
}

export function restorePhonePack() {
  const page = document.documentElement;
  const digest = page.dataset.packDigest;
  if (!digest) return;
  const pack = stored({ code: page.lang, digest });
  if (pack) applyPhoneLanguage("en", pack);
}

export async function loadPhonePack(
  info: PackInfo | undefined,
  fetchPack: () => Promise<Screens | null>,
) {
  if (!info) return;
  const saved = stored(info);
  if (saved) return saved;
  const id = info.code + info.digest;
  const request = pending.get(id) ?? fetchPack().finally(() => pending.delete(id));
  pending.set(id, request);
  const pack = await request;
  if (pack?.digest !== info.digest || pack.code !== info.code) return;
  cached = pack;
  writeStoredJson(key, pack);
  return pack;
}

export function applyPhoneLanguage(language?: "en" | "ko", pack?: Screens) {
  if (!language) return;
  document.documentElement.lang = pack?.code ?? language;
  if (active === pack && language === displayLanguage()) return;
  active = pack;
  setDisplayLanguage(language, pack && { ...pack, name: pack.code });
}
