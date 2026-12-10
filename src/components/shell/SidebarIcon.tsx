export function Icon({
  name,
  className,
  size = 18,
}: { name: string; className?: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <use href={`/appearance/icons.svg#${name}`} />
    </svg>
  );
}
export function SidebarIcon({ icon, active = false }: { icon: string; active?: boolean }) {
  return (
    <i className={`sidebar-icon${active ? " is-active" : ""}`}>
      {active && <Icon name={icon} className="sidebar-icon-back" />}
      <Icon name={icon} className="sidebar-icon-front" />
      {active && <Icon name={icon} className="sidebar-icon-detail" />}
    </i>
  );
}
