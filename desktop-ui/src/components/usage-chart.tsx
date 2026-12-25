import { useText } from "@/features/organizations/language";
import { localDay } from "@/lib/calendar-agenda";
import { type UsageReport, type UsageRow, dollars, summary } from "@/lib/usage";
import { usageChartLabel, usageDayLabel } from "./usage-panel-text";

export function UsageChart({
  report,
  rows,
}: {
  report: UsageReport | null;
  rows: UsageRow[];
}) {
  const t = useText();
  const today = report?.today ?? localDay();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(`${today}T12:00:00`);
    date.setDate(date.getDate() - 6 + i);
    const key = localDay(date);
    const records = rows.filter((r) => r.date === key);
    return {
      key,
      claude: summary(records.filter((r) => r.provider === "claude")).cost,
      codex: summary(records.filter((r) => r.provider === "codex")).cost,
      gemini: summary(records.filter((r) => r.provider === "gemini")).cost,
    };
  });
  const hasGemini = rows.some((r) => r.provider === "gemini");
  const max = Math.max(1, ...days.map((d) => d.claude + d.codex + d.gemini));
  return (
    <div className="usage-chart" role="img" aria-label={usageChartLabel(t, hasGemini)}>
      <div className="chart-y">
        <span>{dollars(max)}</span>
        <span>{dollars(max / 2)}</span>
        <span>$0</span>
      </div>
      <div className="chart-plot">
        <div className="chart-lines">
          <i />
          <i />
          <i />
        </div>
        <div className="chart-bars">
          {days.map((d) => {
            const total = d.claude + d.codex + d.gemini;
            return (
              <div className="chart-day" key={d.key}>
                <div
                  className="bar-track"
                  title={`${d.key} · Claude ${dollars(d.claude)} · Codex ${dollars(d.codex)}${hasGemini ? ` · Gemini ${dollars(d.gemini)}` : ""}`}
                >
                  <div
                    className="stack"
                    style={{
                      height: `${(total / max) * 100}%`,
                      minHeight: total ? 4 : 0,
                    }}
                  >
                    {d.gemini > 0 && <i className="bar-gemini" style={{ flex: d.gemini }} />}
                    <i className="bar-codex" style={{ flex: d.codex }} />
                    <i className="bar-claude" style={{ flex: d.claude }} />
                  </div>
                </div>
                <span className={d.key === today ? "today-label" : ""}>
                  {usageDayLabel(t, d.key, today)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
