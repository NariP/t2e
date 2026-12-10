import type { ReactNode } from "react";
import { Badge } from "./badge";
import "./status-badge.css";

export type StatusTone = "success" | "info" | "warning" | "error" | "neutral" | "review";
export function StatusBadge({
  tone = "neutral",
  children,
}: { tone?: StatusTone; children: ReactNode }) {
  return (
    <Badge variant="secondary" className="status-badge" data-tone={tone}>
      {children}
    </Badge>
  );
}
