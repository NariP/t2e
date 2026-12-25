import { displayLanguage } from "./error-text.ts";

export type Values = Record<string, string | number>;
export type Text = (en: string, ko: string, values?: Values) => string;

const PLACE = /\{(\w+)\}/gu;

function filled(text: string, values?: Values) {
  if (!values) return text;
  return text.replace(PLACE, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

export function textFor(language: "en" | "ko"): Text {
  return language === "ko"
    ? (_en, ko, values) => filled(ko, values)
    : (en, _ko, values) => filled(en, values);
}

export const currentText = (): Text => textFor(displayLanguage());
export const textError = (message: (t: Text) => string) => new Error(message(currentText()));
