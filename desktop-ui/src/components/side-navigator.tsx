import { useStored } from "@/lib/stored";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Button } from "./ui/button";
export function SideNavigator({
  title,
  label,
  storageKey,
  actions,
  className = "",
  children,
  after,
}: {
  title: string;
  label: string;
  storageKey: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
  after?: ReactNode;
}) {
  const [saved, setSaved] = useStored(storageKey);
  const collapsed = saved === "true";
  const contentId = useId();
  return (
    <aside
      className={`project-navigator ${className} ${collapsed ? "collapsed" : ""}`}
      aria-label={label}
    >
      <header>
        <div className="project-nav-heading" inert={collapsed} aria-hidden={collapsed}>
          <strong>{title}</strong>
          {actions}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="project-nav-toggle"
          aria-expanded={!collapsed}
          aria-controls={contentId}
          aria-label={collapsed ? `${title} 목록 펼치기` : `${title} 목록 접기`}
          onClick={() => setSaved(String(!collapsed))}
        >
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
        </Button>
      </header>
      <div id={contentId} className="project-nav-content" inert={collapsed} aria-hidden={collapsed}>
        {children}
      </div>
      {after}
    </aside>
  );
}
