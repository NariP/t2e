import { type ReactNode, useId, useState } from "react";
import { Button } from "../ui/button";
import { Icon } from "./SidebarIcon";

export function SideNavigator({
  title,
  label,
  storageKey,
  className = "",
  actions,
  children,
  ko,
}: {
  title: string;
  label: string;
  storageKey: string;
  className?: string;
  actions: ReactNode;
  children: ReactNode;
  ko: boolean;
}) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(storageKey) === "true");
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
          size="icon"
          className="project-nav-toggle"
          aria-expanded={!collapsed}
          aria-controls={contentId}
          aria-label={
            ko
              ? `${title} 목록 ${collapsed ? "펼치기" : "접기"}`
              : `${collapsed ? "Expand" : "Collapse"} ${title}`
          }
          onClick={() => {
            localStorage.setItem(storageKey, String(!collapsed));
            setCollapsed(!collapsed);
          }}
        >
          <Icon name={collapsed ? "ChevronsRight" : "ChevronsLeft"} size={16} />
        </Button>
      </header>
      <div id={contentId} className="project-nav-content" inert={collapsed} aria-hidden={collapsed}>
        {children}
      </div>
    </aside>
  );
}
