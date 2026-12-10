import { Switch as Primitive } from "radix-ui";
import "./checkbox.css";
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <Primitive.Root
      className="ui-switch"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onCheckedChange={onChange}
    >
      <Primitive.Thumb className="ui-switch-thumb" />
    </Primitive.Root>
  );
}
