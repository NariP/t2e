import type { ComponentProps } from "react";
import "./rows.css";
const cls = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");
export function MenuButton({
  size = "default",
  active,
  className,
  ...props
}: ComponentProps<"button"> & { size?: "default" | "lg"; active?: boolean }) {
  return (
    <button
      data-slot="menu-button"
      title={props["aria-label"]}
      data-size={size}
      data-active={active || undefined}
      className={cls("ui-menu-button", className)}
      {...props}
    />
  );
}
export function Item({
  variant = "default",
  size = "default",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: "default" | "outline"; size?: "default" | "sm" }) {
  return (
    <button
      data-slot="item"
      data-variant={variant}
      data-size={size}
      className={cls("ui-item", className)}
      {...props}
    />
  );
}
export const ItemMedia = ({ className, ...props }: ComponentProps<"span">) => (
  <span className={cls("ui-item-media", className)} {...props} />
);
export const ItemContent = ({ className, ...props }: ComponentProps<"span">) => (
  <span className={cls("ui-item-content", className)} {...props} />
);
export const ItemTitle = ({ className, ...props }: ComponentProps<"strong">) => (
  <strong className={cls("ui-item-title", className)} {...props} />
);
export const ItemDescription = ({ className, ...props }: ComponentProps<"span">) => (
  <span className={cls("ui-item-description", className)} {...props} />
);
export const ItemActions = ({ className, ...props }: ComponentProps<"span">) => (
  <span className={cls("ui-item-actions", className)} {...props} />
);
export function Pressable({ className, ...props }: ComponentProps<"button">) {
  return <button data-slot="pressable" className={cls("ui-pressable", className)} {...props} />;
}
export const inputGroup = "ui-input-group";
