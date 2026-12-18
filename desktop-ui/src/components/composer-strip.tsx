import { ChevronUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CountBadge, formatCount } from "./count-badge";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import "./composer-strip.css";

type Count = { label: string; count: number };
export type StripItem = {
  badge?: { count: number; warning: boolean };
  name: string;
  counts: Count[];
  empty?: string;
  icon?: ReactNode;
  triggerLabel?: string;
  panelLabel?: string;
  panelClass?: string;
  content: (close: () => void) => ReactNode;
};

export function stripLabel({ name, counts, empty }: Pick<StripItem, "name" | "counts" | "empty">) {
  const parts = [name];
  for (const { label, count } of counts) {
    const value = formatCount(count);
    if (value) parts.push(`${label} ${value}`);
  }
  if (parts.length === 1 && empty) parts.push(empty);
  return parts.join(" · ");
}

export function ComposerStrip({
  items,
  className = "",
}: { items: StripItem[]; className?: string }) {
  const [opened, setOpened] = useState<string>();
  if (!items.length) return null;
  return (
    <div className={`composer-strip ${className}`}>
      {items.map((item) => (
        <Popover
          key={item.name}
          open={opened === item.name}
          onOpenChange={(open) =>
            setOpened((current) => {
              if (open) return item.name;
              return current === item.name ? undefined : current;
            })
          }
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={item.triggerLabel}
              title={item.triggerLabel}
            >
              {item.icon}
              <span className="truncate">{item.badge ? item.name : stripLabel(item)}</span>
              {item.badge && (
                <CountBadge
                  count={item.badge.count}
                  tone={item.badge.warning ? "warning" : "default"}
                />
              )}
              <ChevronUp size={14} aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            onCloseAutoFocus={(event) => {
              if (document.activeElement?.matches("textarea")) event.preventDefault();
            }}
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            className={`composer-drawer ${item.panelClass ?? ""}`}
            aria-label={item.panelLabel ?? item.name}
          >
            {item.content(() => setOpened(undefined))}
          </PopoverContent>
        </Popover>
      ))}
    </div>
  );
}
