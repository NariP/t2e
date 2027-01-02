import { useText } from "@/features/organizations/language";
import { type ChatChartData, chartDomain } from "@/lib/chat-blocks";
import { formatNumber } from "@/lib/format";
import { withKeys } from "@/lib/keys";
import { useId } from "react";

export function ChatChart({ chart }: { chart: ChatChartData }) {
  const t = useText();
  const id = useId();
  const { min, max } = chartDomain(chart.data);
  const scale = (n: number) => ((n - min) / (max - min)) * 100;
  const format = (n: number) =>
    `${formatNumber(n, { maximumFractionDigits: 2 })}${chart.unit || ""}`;
  const points = chart.data
    .map(
      (p, i) =>
        `${chart.data.length === 1 ? 50 : (i / (chart.data.length - 1)) * 100},${100 - scale(p.value)}`,
    )
    .join(" ");
  return (
    <figure className="chat-block chat-chart" aria-labelledby={id}>
      <figcaption id={id}>{chart.title}</figcaption>
      {chart.type === "bar" ? (
        <ul className="chat-bars">
          {withKeys(chart.data, (p) => p.label).map(({ key, item: p }) => (
            <li key={key}>
              <div>
                <span>{p.label}</span>
                <span>{format(p.value)}</span>
              </div>
              <div className="chat-bar-track">
                <i className="chat-chart-zero" style={{ left: `${scale(0)}%` }} />
                <i
                  className="chat-bar-fill"
                  style={{
                    left: `${Math.min(scale(0), scale(p.value))}%`,
                    width: `${Math.abs(scale(p.value) - scale(0))}%`,
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="chat-line-limits">
            <span>{t("Max {value}", "최대 {value}", { value: format(max) })}</span>
            <span>{t("Min {value}", "최소 {value}", { value: format(min) })}</span>
          </div>
          <svg
            className="chat-line"
            viewBox="-2 -5 104 110"
            preserveAspectRatio="none"
            role="img"
            aria-label={t(
              "{title}. See each value in the data table below.",
              "{title}. 아래 데이터 표에서 각 값을 확인할 수 있어요.",
              { title: chart.title },
            )}
          >
            <line
              x1="0"
              x2="100"
              y1={100 - scale(0)}
              y2={100 - scale(0)}
              className="chat-line-axis"
            />
            <polyline points={points} />
            {withKeys(chart.data, (p) => p.label).map(({ key, item: p }, i) => (
              <circle
                key={key}
                cx={chart.data.length === 1 ? 50 : (i / (chart.data.length - 1)) * 100}
                cy={100 - scale(p.value)}
                r="1"
              >
                <title>
                  {p.label}: {format(p.value)}
                </title>
              </circle>
            ))}
          </svg>
          <div className="chat-line-labels">
            <span>{chart.data[0]?.label}</span>
            <span>{chart.data.length > 1 ? chart.data.at(-1)?.label : ""}</span>
          </div>
        </>
      )}
      <details>
        <summary>{t("View data", "데이터 보기")}</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">{t("Item", "항목")}</th>
              <th scope="col">{t("Value", "값")}</th>
            </tr>
          </thead>
          <tbody>
            {withKeys(chart.data, (p) => p.label).map(({ key, item: p }) => (
              <tr key={key}>
                <th scope="row">{p.label}</th>
                <td>{format(p.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
