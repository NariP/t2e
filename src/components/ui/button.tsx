import type { ComponentProps } from "react";

export function Button({
  variant = "default",
  size = "default",
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive" | "link";
  size?: "default" | "sm" | "lg" | "icon";
}) {
  return (
    <button type={type} data-slot="button" data-variant={variant} data-size={size} {...props} />
  );
}
