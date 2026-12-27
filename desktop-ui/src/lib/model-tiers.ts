import type { Text } from "@/features/organizations/language";
import { DEFAULT_TIER_PRESET } from "../features/organizations/tier-presets.ts";
import type { Provider } from "./providers";
import type { Session } from "./workspace";
export const unsetPreferredLabel = (t: Text) =>
  t("Not set (keeps the conversation's AI)", "지정 안 함 (대화의 AI 그대로)");

export type TierCell = { model: string; effort: string; fallback?: string };
export type TierRow = { preferred?: Provider | "" } & {
  [key in Provider]: TierCell;
};
export type TierTable = Record<TierKey, TierRow>;
export type TierKey = "lead" | "design" | "review" | "build" | "light" | "polish";
export const TIER_KEYS: TierKey[] = ["lead", "design", "review", "build", "light", "polish"];
export function tiers(t: Text): { key: TierKey; label: string; use: string }[] {
  return [
    {
      key: "lead",
      label: t("Lead", "지휘"),
      use: t(
        "Bot chat — understand, split up, choose who takes it, judge the result",
        "봇 대화 — 알아듣고, 나누고, 맡길 곳 정하고, 결과 판단",
      ),
    },
    {
      key: "design",
      label: t("Design", "설계"),
      use: t(
        "Structure · root cause · plan → handoff document",
        "구조 잡기 · 원인 분석 · 계획 → 인계 문서",
      ),
    },
    {
      key: "review",
      label: t("Review", "점검"),
      use: t("Review the design independently before it runs", "설계를 실행 전에 독립적으로 점검"),
    },
    {
      key: "build",
      label: t("Build", "실행"),
      use: t(
        "Change things to the agreed plan · small, clear tasks",
        "정해진 계획대로 고치기 · 작고 분명한 일",
      ),
    },
    {
      key: "light",
      label: t("Light", "가벼움"),
      use: t(
        "Filter notifications · report sentences · naming",
        "알림 거르기 · 보고 문장 · 이름 짓기",
      ),
    },
    {
      key: "polish",
      label: t("Polish", "윤문"),
      use: t(
        "Polish writing — keep the meaning, fix only the sentences",
        "글 다듬기 — 뜻은 그대로 두고 문장만 고치기",
      ),
    },
  ];
}
export const botTiers = (t: Text) => tiers(t).filter((tier) => tier.key !== "polish");
export const presetTiers = (t: Text, preset: string) =>
  preset === DEFAULT_TIER_PRESET ? tiers(t) : botTiers(t);
export const tierLabel = (t: Text, key?: string) =>
  tiers(t).find((tier) => tier.key === key)?.label;

export function modelLabel(id: string | null | undefined, t: Text) {
  if (!id) return t("Default model", "기본 모델");
  if (id === "default") return t("Default model", "기본 모델");
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(id);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (m) {
    const [, family = "", major = "", minor] = m;
    return `${cap(family)} ${major}${minor ? `.${minor}` : ""}`;
  }
  const g = /^gemini-(.+?)(?:-(?:low|medium|high|xhigh|max))?$/.exec(id);
  if (g) return `Gemini ${(g[1] ?? "").split("-").map(cap).join(" ")}`;
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${cap(gpt[2] ?? "")}`;
  if (/^[a-z]+$/.test(id)) return cap(id);
  return id;
}

export function taskModel(s: Pick<Session, "model" | "effort" | "settingsHistory">) {
  const history = s.settingsHistory ?? [];
  const tier = [...history].reverse().find((h) => h.event === "tier") as
    | (Session["settingsHistory"][number] & {
        tier?: string;
        substituted?: boolean;
        family?: string;
      })
    | undefined;
  const ran = [...history].reverse().find((h) => !h.event && h.model);
  const swapped = history.some((h) => h.event === "model_fallback");
  return {
    tier: tier?.tier,
    model: ran?.model || s.model || undefined,
    effort: s.effort || undefined,
    substituted: !!tier?.substituted || swapped,
    wanted: tier?.family,
  };
}
