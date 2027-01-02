export type Language = 'en' | 'ko';
export type Values = Record<string, string | number>;
export type Text = (en: string, ko: string, values?: Values) => string;

const PLACE = /\{(\w+)\}/gu;
let display: Language = 'en';

let pack: Record<string, string> | undefined;

export function showIn(language: unknown, entries?: Record<string, string>) {
  pack = entries;
  display = language === 'ko' ? 'ko' : 'en';
}

export const text: Text = (en, ko, values) => {
  const chosen = display === 'ko' ? ko : pack?.[en] ?? en;
  if (!values) return chosen;
  return chosen.replace(PLACE, (whole, name: string) => (name in values ? String(values[name]) : whole));
};
