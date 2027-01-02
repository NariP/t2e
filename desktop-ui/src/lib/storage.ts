import type { Text } from "@/features/organizations/language";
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

function groups(t: Text): Record<string, string> {
  return {
    cache: t("Cache", "캐시"),
    temp: t("Temporary files", "임시 파일"),
    media: t("Finished media", "완성물"),
    sessions: t("Archived sessions", "보관 세션"),
    attachments: t("Attachments", "첨부"),
  };
}
export function storageItemLabel(t: Text, id: string): { group: string; name: string } {
  const [group = "", ...rest] = id.split("/");
  return { group: groups(t)[group] ?? group, name: rest.join("/") || id };
}
