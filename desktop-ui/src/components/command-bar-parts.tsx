import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

const SOLID = { card: "border-border/50 bg-card", popover: "border-border/50 bg-popover" };

export function overlaySurface(glass: boolean, solid: keyof typeof SOLID) {
  return `${glass ? "border-transparent" : SOLID[solid]} shadow-xl`;
}

export function RoundButton({
  label,
  hint,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={hint}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="flex size-4.5 items-center justify-center rounded-full bg-muted [--icon-art-size:10px] [--icon-stroke:2.5]">
        {children}
      </span>
    </Button>
  );
}
