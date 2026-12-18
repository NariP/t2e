import type { ComponentProps } from "react";
import "./count-badge.css";

export function formatCount(count: number) {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

type BadgeProps = ComponentProps<"b"> & { count: number; tone?: "default" | "warning" };

export function CountBadge({ count, tone = "default", className = "", ...props }: BadgeProps) {
  const text = formatCount(count);
  if (!text) return null;
  return (
    <b {...props} className={`count-badge ${className}`} data-tone={tone}>
      {text}
    </b>
  );
}
