import { displayEntries, displayLanguage } from "./error-text.ts";
import { PLACE } from "./pack-entries.ts";

export type Values = Record<string, string | number>;
export type Text = (en: string, ko: string, values?: Values) => string;

function filled(text: string, values?: Values) {
  if (!values) return text;
  return text.replace(PLACE, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

const english: Text = (en, _ko, values) => filled(en, values);
const korean: Text = (_en, ko, values) => filled(ko, values);
let previous: Map<string, string> | undefined;
let translated: Text = english;

export function textFor(language: "en" | "ko"): Text {
  if (language === "ko") return korean;
  const entries = displayEntries();
  if (!entries) return english;
  if (entries !== previous) {
    previous = entries;
    translated = (en, _ko, values) => filled(entries.get(en) ?? en, values);
  }
  return translated;
}

export const currentText = (): Text => textFor(displayLanguage());
export const textError = (message: (t: Text) => string) => new Error(message(currentText()));
