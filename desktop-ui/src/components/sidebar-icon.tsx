import type { LucideIcon } from "lucide-react";

export function SidebarIcon({
  icon: Icon,
  active = false,
  size = 16,
}: { icon: LucideIcon; active?: boolean; size?: number }) {
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: the icon wrapper is not focusable; the rail hides label spans, so the icon keeps the original i element
    <i className={`sidebar-icon${active ? " is-active" : ""}`} aria-hidden="true">
      {active && <Icon className="sidebar-icon-back" size={size} strokeWidth={1.7} />}
      <Icon className="sidebar-icon-front" size={size} strokeWidth={1.7} />
      {active && <Icon className="sidebar-icon-detail" size={size} strokeWidth={1.7} />}
    </i>
  );
}
