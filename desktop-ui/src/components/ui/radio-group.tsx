import { RadioGroup as Primitive } from "radix-ui";
import type { ReactNode } from "react";
import "./controls.css";
export function RadioGroup({
  value,
  onValueChange,
  disabled,
  label,
  className,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Primitive.Root
      className={className}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      aria-label={label}
    >
      {children}
    </Primitive.Root>
  );
}
export function Radio({
  value,
  disabled,
  className,
  children,
}: { value: string; disabled?: boolean; className?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Radix 라디오 항목이 안에 있다
    <label
      className={className ? `ui-radio ${className}` : "ui-radio"}
      data-disabled={disabled || undefined}
    >
      <Primitive.Item className="ui-radio-box" value={value} disabled={disabled}>
        <Primitive.Indicator className="ui-radio-dot" />
      </Primitive.Item>
      {children}
    </label>
  );
}
