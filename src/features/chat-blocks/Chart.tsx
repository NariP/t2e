import type { z } from "zod";
import type { chartSchema } from "./catalog";
export function Chart({ value }: { value: z.infer<typeof chartSchema> }) {
  const { data, title, unit, type } = value;
  const low = Math.min(0, ...data.map((p) => p.value));
  const high = Math.max(low + 1, 0, ...data.map((p) => p.value));
  const y = (n: number) => 130 - (120 * (n - low)) / (high - low);
  const x = (i: number) => ((i + 0.5) * 300) / data.length;
  const width = Math.min(45, 220 / data.length);
  return (
    <figure>
      <figcaption>{title}</figcaption>
      <svg viewBox="0 0 300 145" role="img" aria-label={title}>
        <title>{title}</title>
        <line x1="0" x2="300" y1={y(0)} y2={y(0)} stroke="currentColor" />
        {type === "line" ? (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            points={data.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")}
          />
        ) : (
          data.map((p, i) => (
            <rect
              key={x(i)}
              x={x(i) - width / 2}
              y={Math.min(y(0), y(p.value))}
              width={width}
              height={Math.abs(y(0) - y(p.value))}
              fill="currentColor"
            />
          ))
        )}
      </svg>
      <table>
        <tbody>
          {data.map((p, i) => (
            <tr key={x(i)}>
              <th>{p.label}</th>
              <td>
                {p.value}
                {unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
