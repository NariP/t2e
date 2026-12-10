import { Slider as Primitive } from "radix-ui";
import "./controls.css";
export function Slider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  label,
  className,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <Primitive.Root
      className={className ? `ui-slider ${className}` : "ui-slider"}
      value={[value]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={([next]) => {
        if (next !== undefined) onChange(next);
      }}
    >
      <Primitive.Track className="ui-slider-track">
        <Primitive.Range className="ui-slider-range" />
      </Primitive.Track>
      <Primitive.Thumb className="ui-slider-thumb" aria-label={label} />
    </Primitive.Root>
  );
}
