import { Slider } from "@/components/ui/slider";
import { useState } from "react";
import type { SimulatorView } from "./frame-document";

const WIDTH = 100;
const HEIGHT = 40;

export function graphPoints(values: number[], level: number, max: number) {
  const top = Math.max(1, ...values) * (max || 1);
  const step = WIDTH / Math.max(1, values.length - 1);
  return values
    .map((value, index) => {
      const x = index * step;
      const y = HEIGHT - (value * level * HEIGHT) / top;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

export function AddonSimulator({ view }: { view: SimulatorView }) {
  const [level, setLevel] = useState(() => Math.min(view.max, Math.max(view.min, view.initial)));
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <div className="flex items-center gap-3">
        <span>{view.label}</span>
        <Slider
          className="flex-1"
          label={view.label}
          min={view.min}
          max={view.max}
          value={level}
          onChange={setLevel}
        />
        <output className="min-w-6 text-right tabular-nums">{level}</output>
      </div>
      <svg
        className="block h-20 w-full"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={view.label}
      >
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          points={graphPoints(view.values, level, view.max)}
        />
      </svg>
    </div>
  );
}
