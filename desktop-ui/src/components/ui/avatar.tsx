import type { ComponentProps } from "react";
import "./avatar.css";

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
