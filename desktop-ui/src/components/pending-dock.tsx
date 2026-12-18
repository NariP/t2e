import type { ReactNode } from "react";
import "./pending-dock.css";

export function PendingDock({ latest, children }: { latest?: ReactNode; children?: ReactNode }) {
  return (
    <div className="pending-dock">
      <div className="pending-dock-stack">
        {latest}
        <section className="pending-dock-cards" aria-label="답을 기다리는 확인" aria-live="polite">
          {children}
        </section>
      </div>
    </div>
  );
}
