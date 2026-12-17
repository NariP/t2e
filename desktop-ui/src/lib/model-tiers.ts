import type { Provider } from "./providers";
import type { Session } from "./workspace";
export type TierCell = { model: string; effort: string; fallback?: string };
export type TierRow = {
  preferred?: Provider | "";
  claude: TierCell;
  codex: TierCell;
  gemini: TierCell;
};
export type TierTable = Record<TierKey, TierRow>;
export type TierKey = "lead" | "design" | "review" | "build" | "light";
export const TIERS: { key: TierKey; label: string; use: string }[] = [
  { key: "lead", label: "지휘", use: "봇 대화 — 알아듣고, 나누고, 맡길 곳 정하고, 결과 판단" },
  { key: "design", label: "설계", use: "구조 잡기 · 원인 분석 · 계획 → 인계 문서" },
  { key: "review", label: "점검", use: "설계를 실행 전에 독립적으로 점검" },
  { key: "build", label: "실행", use: "정해진 계획대로 고치기 · 작고 분명한 일" },
  { key: "light", label: "가벼움", use: "알림 거르기 · 보고 문장 · 이름 짓기" },
];
export const tierLabel = (key?: string) => TIERS.find((t) => t.key === key)?.label;

export function modelLabel(id?: string | null) {
  if (!id) return "기본 모델";
  if (id === "default") return "기본 모델";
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
