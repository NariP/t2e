import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import "./select.css";
import type { ReactNode } from "react";

const emptyValue = "__default_selection__";
export function Select({
  value,
  onValueChange,
  onOpenChange,
  open,
  options,
  label,
  disabled,
  compact = false,
  small = false,
  iconOnly = false,
  id,
  name,
  required,
}: {
  value: string;
  onValueChange: (value: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  options: { value: string; label: string; icon?: ReactNode; disabled?: boolean }[];
  label: string;
  disabled?: boolean;
  compact?: boolean;
  small?: boolean;
  iconOnly?: boolean;
  id?: string;
  name?: string;
  required?: boolean;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <SelectPrimitive.Root
      value={value || (required ? "" : emptyValue)}
      disabled={disabled}
      name={name}
      required={required}
      open={open}
      onOpenChange={onOpenChange}
      onValueChange={(next) => onValueChange(next === emptyValue ? "" : next)}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={iconOnly ? `${label}: ${selected?.label || ""}` : label}
        title={iconOnly ? selected?.label : undefined}
        className={`select-trigger${compact ? " select-compact" : ""}${small ? " select-small" : ""}${iconOnly ? " select-icon-only" : ""}`}
      >
        <SelectPrimitive.Value>
          <span className="select-value">
            {selected?.icon}
            {!iconOnly && (selected?.label || label)}
          </span>
        </SelectPrimitive.Value>
        <SelectPrimitive.Icon asChild>
          <ChevronDown size={16} />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="select-content"
          position="popper"
          sideOffset={6}
          collisionPadding={12}
        >
          <SelectPrimitive.ScrollUpButton className="select-scroll">
            <ChevronUp size={16} />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value || emptyValue}
                disabled={option.disabled}
                className="select-item"
                textValue={option.label}
              >
                {option.icon}
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="select-check">
                  <Check size={16} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="select-scroll">
            <ChevronDown size={16} />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
