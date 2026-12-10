import { z } from "zod";

export const storageCardSchema = z.strictObject({ ticket: z.string().min(1).max(100) });
export function storageTicket(source: string): string | null {
  if (source.length > 1000) return null;
  try {
    return storageCardSchema.parse(JSON.parse(source)).ticket;
  } catch {
    return null;
  }
}

export type StorageItem = { id: string; bytes: number; busy: boolean };
export type StorageReview = { items: StorageItem[]; expires: number };

const units = ["B", "KB", "MB", "GB", "TB"];
export function storageSize(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

const groups: Record<string, string> = {
  cache: "캐시",
  temp: "임시 파일",
  media: "완성물",
  sessions: "보관 세션",
  attachments: "첨부",
};
export function storageItemLabel(id: string): { group: string; name: string } {
  const [group = "", ...rest] = id.split("/");
  return { group: groups[group] ?? group, name: rest.join("/") || id };
}
