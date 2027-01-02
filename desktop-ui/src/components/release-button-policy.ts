import type { Language } from "@/features/organizations/language";
import { textFor } from "../lib/translation.ts";

export type UpdateProgress = {
  stage?: "downloading" | "installing" | null;
  downloaded?: number;
  total?: number | null;
};

export function releaseButtonLabel({
  version,
  busy,
  stage,
  downloaded = 0,
  total,
  language,
}: UpdateProgress & { version: string; busy: boolean; language: Language }) {
  const t = textFor(language);
  if (!busy || !stage) return t("Update to v{version}", "v{version}으로 업데이트", { version });
  if (stage === "installing") return t("Installing…", "설치 중…");
  const label = t("Downloading…", "다운로드 중…");
  if (!total || total <= 0) return label;
  const percent = Math.min(100, Math.round((downloaded / total) * 100));
  return `${label} ${percent}%`;
}
