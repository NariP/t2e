import type { LucideIcon } from "lucide-react";

export function SidebarIcon({
  icon: Icon,
  active = false,
}: { icon: LucideIcon; active?: boolean }) {
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: the icon wrapper is not focusable; the rail hides label spans, so the icon keeps the original i element
    <i className={`sidebar-icon${active ? " is-active" : ""}`} aria-hidden="true">
      {active && <Icon className="sidebar-icon-back" size={18} strokeWidth={1.7} />}
      <Icon className="sidebar-icon-front" size={18} strokeWidth={1.7} />
      {active && <Icon className="sidebar-icon-detail" size={18} strokeWidth={1.7} />}
    </i>
  );
}
