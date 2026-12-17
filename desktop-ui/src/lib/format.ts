import { displayLanguage } from "./error-text.ts";

const locale = () => (displayLanguage() === "ko" ? "ko-KR" : "en-US");
type DateValue = string | number | Date;
export const formatDate = (value: DateValue, options?: Intl.DateTimeFormatOptions) =>
  new Date(value).toLocaleDateString(locale(), options);
export const formatTime = (value: DateValue, options?: Intl.DateTimeFormatOptions) =>
  new Date(value).toLocaleTimeString(locale(), options);
export const formatDateTime = (value: DateValue, options?: Intl.DateTimeFormatOptions) =>
  new Date(value).toLocaleString(locale(), options);
export function localDateKey(value: DateValue = new Date()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
export const formatNumber = (value: number, options?: Intl.NumberFormatOptions) =>
  value.toLocaleString(locale(), options);
const units = ["B", "KB", "MB", "GB", "TB"];
export function formatBytes(bytes: number) {
  let value = Math.max(0, bytes);
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i++;
  }
  const digits = i ? 1 : 0;
  return `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${units[i]}`;
}
export const gigabytes = (bytes: number) =>
  formatNumber(bytes / 1024 ** 3, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
