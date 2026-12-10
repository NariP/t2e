import type { ComponentProps } from "react";
import "./input.css";
type Look = {
  size?: "default" | "sm";
  bare?: boolean;
};
const look = (bare: boolean | undefined, className: string | undefined) =>
  [bare ? "ui-input-bare" : "ui-input", className].filter(Boolean).join(" ");
export function Input({
  size = "default",
  bare,
  className,
  ...props
}: Omit<ComponentProps<"input">, "size"> & Look) {
  return <input data-slot="input" data-size={size} className={look(bare, className)} {...props} />;
}
export function Textarea({
  size = "default",
  bare,
  className,
  ...props
}: ComponentProps<"textarea"> & Look) {
  return (
    <textarea data-slot="textarea" data-size={size} className={look(bare, className)} {...props} />
  );
}
