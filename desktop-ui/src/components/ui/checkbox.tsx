import { useText } from "@/features/organizations/language";
import { Check } from "lucide-react";
import { Checkbox as Primitive } from "radix-ui";
import type { ReactNode } from "react";
import "./checkbox.css";
export function Checkbox({
  checked,
  onChange,
  children,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Radix 체크박스가 안에 있다
    <label
      className={className ? `ui-checkbox ${className}` : "ui-checkbox"}
      data-disabled={disabled || undefined}
    >
      <Primitive.Root
        className="ui-checkbox-box"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      >
        <Primitive.Indicator>
          <Check size={13} strokeWidth={3} aria-hidden="true" />
        </Primitive.Indicator>
      </Primitive.Root>
      <span>{children}</span>
    </label>
  );
}
export function CheckMark({ checked }: { checked: boolean }) {
  const t = useText();
  return (
    <span
      role="img"
      aria-label={checked ? t("Done", "완료") : t("Not done", "미완료")}
      className="ui-checkbox-box ui-checkbox-mark"
      data-state={checked ? "checked" : "unchecked"}
    >
      {checked && <Check size={13} strokeWidth={3} aria-hidden="true" />}
    </span>
  );
}
