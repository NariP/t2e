import { useText } from "@/features/organizations/language";
import { type EarlyAnswer, planLabel } from "@/lib/early-answer";
import type { ReactNode } from "react";
import "./early-answer.css";

const CODE_TOKEN_RE =
  /(`[^`\n]+`|\b[\w./-]+\.(?:ts|tsx|js|mjs|cjs|py|rs|json|md|css|sql)(?::\d+(?:[-·]\d+)?)?)/g;

function renderInlineCodeChips(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(CODE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      parts.push(text.slice(lastIndex, idx));
    }
    const raw = match[0];
    const code = raw.startsWith("`") && raw.endsWith("`") ? raw.slice(1, -1) : raw;
    parts.push(
      <code key={`${idx}-${code}`} className="early-code-chip">
        {code}
      </code>,
    );
    lastIndex = idx + raw.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function EarlyAnswerCard({ data }: { data: EarlyAnswer }) {
  const t = useText();
  const isDirect = data.confidence === "직접 확인";
  const hasCaveats = Boolean(data.caveats?.length);
  const hasFoot = Boolean(data.confidence || data.basis || hasCaveats);
  const leadClass =
    data.items.length > 0
      ? "m-0 text-[13.5px] font-semibold leading-snug text-foreground"
      : "m-0 text-[13.5px] leading-relaxed text-foreground";
  return (
    <section
      className="early-answer-card my-1 overflow-hidden bg-card"
      aria-label={t("Early answer", "먼저 답")}
    >
      <div className="early-answer-head flex flex-col items-start gap-1 px-3.5 py-2.5">
        <span className="early-answer-badge inline-flex h-[22px] shrink-0 items-center rounded-md px-2 text-[11.5px] font-bold">
          {t("Early answer", "먼저 답")}
        </span>
        {data.task ? (
          <span className="text-[13px] font-semibold leading-snug text-foreground">
            {data.task}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-2.5 p-3.5">
        {data.intro ? <p className={leadClass}>{renderInlineCodeChips(data.intro)}</p> : null}
        {data.items.length > 0 ? (
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {data.items.map((item, idx) => (
              <li
                key={`${item.index ?? idx}-${item.label ?? ""}`}
                className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-2 text-[13.5px] leading-normal"
              >
                <span className="early-answer-num inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-secondary text-[11.5px] font-bold text-muted-foreground tabular-nums">
                  {item.index ?? idx + 1}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  {item.label ? (
                    <strong className="text-[13.5px] font-semibold leading-snug text-foreground">
                      {item.label}
                    </strong>
                  ) : null}
                  <span className="text-[13px] leading-relaxed text-muted-foreground">
                    {renderInlineCodeChips(item.description)}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        ) : null}
        {data.plan ? (
          <div className="early-answer-plan flex flex-col gap-0.5 rounded-lg px-3 py-2.5">
            <strong className="early-answer-plan-title text-xs">
              {planLabel(t, data) ?? t("Fix plan (continuing)", "수정 계획 (이어서 진행)")}
            </strong>
            <p className="m-0 text-[13px] leading-relaxed text-foreground">
              {renderInlineCodeChips(data.plan)}
            </p>
          </div>
        ) : null}
      </div>
      {hasFoot ? (
        <div className="early-answer-foot flex flex-wrap items-center gap-1.5 px-3.5 py-2 text-xs text-muted-foreground">
          {data.confidence ? (
            <span
              className={`early-answer-kind inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                isDirect ? "is-direct" : "is-inferred"
              }`}
            >
              {data.confidence}
            </span>
          ) : null}
          {data.basis ? <span className="leading-snug">{data.basis}</span> : null}
          {hasCaveats ? (
            <span className="leading-snug">
              ·{" "}
              {t("Limits: {caveats}", "확인 한계: {caveats}", {
                caveats: data.caveats?.join("; ") ?? "",
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
