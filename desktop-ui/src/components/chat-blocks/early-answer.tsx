import type { EarlyAnswer } from "@/lib/early-answer";
import "./early-answer.css";

export function EarlyAnswerCard({ data }: { data: EarlyAnswer }) {
  const isDirect = data.confidence === "직접 확인";
  return (
    <section className="early-answer-card my-1 overflow-hidden bg-card" aria-label="먼저 답">
      <div className="early-answer-head flex flex-wrap items-center gap-2 px-3.5 py-2.5">
        <span className="early-answer-badge inline-flex h-5 shrink-0 items-center rounded-md px-2 text-[11px] font-bold">
          먼저 답
        </span>
        {data.task ? (
          <span className="text-[13px] font-semibold leading-snug text-foreground">
            {data.task}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-2.5 px-3.5 py-3">
        {data.intro ? (
          <p className="m-0 text-[13.5px] leading-relaxed text-foreground">{data.intro}</p>
        ) : null}
        {data.items.length > 0 ? (
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {data.items.map((item, idx) => (
              <li
                key={`${item.index ?? idx}-${item.label ?? ""}`}
                className="flex flex-col gap-0.5"
              >
                {item.label ? (
                  <div className="text-[13px] font-bold leading-snug text-foreground">
                    {item.index ? `${item.index}) ` : ""}
                    {item.label}
                  </div>
                ) : null}
                <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">
                  {!item.label && item.index ? `${item.index}) ` : ""}
                  {item.description}
                </p>
              </li>
            ))}
          </ol>
        ) : null}
        {data.plan ? (
          <div className="early-answer-plan flex flex-col gap-1 rounded-lg px-3 py-2.5">
            <span className="text-[11px] font-bold text-muted-foreground">수정 계획</span>
            <p className="m-0 text-[13.5px] leading-relaxed text-foreground">{data.plan}</p>
          </div>
        ) : null}
      </div>
      {data.confidence || data.basis ? (
        <div className="early-answer-foot flex flex-wrap items-center gap-2 px-3.5 py-2.5">
          {data.confidence ? (
            <span
              className={`inline-flex h-5 items-center rounded-md px-1.5 text-[11px] font-semibold ${
                isDirect ? "early-answer-kind is-direct" : "bg-muted text-muted-foreground"
              }`}
            >
              {data.confidence}
            </span>
          ) : null}
          {data.basis ? (
            <span className="text-xs leading-snug text-muted-foreground">{data.basis}</span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
