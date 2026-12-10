import { Tooltip } from "radix-ui";
import type { ReactElement } from "react";
import "./sidebar-tooltip.css";

export function SidebarTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip.Root delayDuration={250}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="sidebar-tooltip"
          side="right"
          sideOffset={10}
          collisionPadding={8}
        >
          {label}
          <Tooltip.Arrow className="sidebar-tooltip-arrow" width={8} height={4} />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
