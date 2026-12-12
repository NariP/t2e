import type { Language } from "@/features/organizations/language";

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
  const korean = language === "ko";
  if (!busy || !stage) return korean ? `v${version}으로 업데이트` : `Update to v${version}`;
  if (stage === "installing") return korean ? "설치 중…" : "Installing…";
  const label = korean ? "다운로드 중…" : "Downloading…";
  if (!total || total <= 0) return label;
  const percent = Math.min(100, Math.round((downloaded / total) * 100));
  return `${label} ${percent}%`;
}
