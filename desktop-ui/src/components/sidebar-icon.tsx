import type { LucideIcon } from "lucide-react";

export function SidebarIcon({
  icon: Icon,
  active = false,
}: { icon: LucideIcon; active?: boolean }) {
  return (
    <i className={`sidebar-icon${active ? " is-active" : ""}`}>
      {active && <Icon aria-hidden="true" className="sidebar-icon-back" />}
      <Icon aria-hidden="true" className="sidebar-icon-front" />
      {active && <Icon aria-hidden="true" className="sidebar-icon-detail" />}
    </i>
  );
}
