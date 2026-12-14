import type { ComponentProps } from "react";
import "./avatar.css";

export function avatarInitials(hint: string) {
  const [first = "", second] = hint.split(/\s+/u);
  const letters = second
    ? [Array.from(first)[0], Array.from(second)[0]]
    : Array.from(first).slice(0, 2);
  return letters.join("").toUpperCase();
}

type AvatarProps = ComponentProps<"span"> & { size?: "sm" | "default" | "lg" };

export function Avatar({ size = "default", ...props }: AvatarProps) {
  return <span data-slot="avatar" data-size={size} {...props} />;
}

export function AvatarFallback(props: ComponentProps<"span">) {
  return <span data-slot="avatar-fallback" {...props} />;
}

export function AvatarBadge(props: ComponentProps<"span">) {
  return <span data-slot="avatar-badge" {...props} />;
}

export function AvatarGroup(props: ComponentProps<"span">) {
  return <span data-slot="avatar-group" {...props} />;
}
