import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attemptSync } from "../../lib/attempt";
import { type PanelId, activate, closeTab, isPanel, panelIds, panelNames, restore } from "./panels";
export function Workbench({
  thread,
  ko,
  children,
  render,
}: { thread: string; ko: boolean; children: ReactNode; render: (id: PanelId) => ReactNode }) {
  const [state, setState] = useState(() =>
    attemptSync(
      () => restore(JSON.parse(sessionStorage.getItem(`t2e:workbench:${thread}`) ?? "null")),
      () => restore(null),
    ),
  );
  useEffect(() => {
    try {
      sessionStorage.setItem(`t2e:workbench:${thread}`, JSON.stringify(state));
    } catch {}
  }, [thread, state]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const { id, scope } = (e as CustomEvent<{ id: unknown; scope: string }>).detail;
      if (scope === thread && isPanel(id)) setState((s) => activate(s, id));
    };
    window.addEventListener("t2e:workbench", onOpen);
    return () => window.removeEventListener("t2e:workbench", onOpen);
  }, [thread]);
  const label = (id: PanelId) => panelNames[id][ko ? 1 : 0];
  return (
    <div className="workbench" data-open={!!state.active}>
      <div className="workbench-chat">
        <Label>
          {ko ? "작업 패널" : "Work panel"}
          <Select
            value=""
            onChange={(e) => {
              if (isPanel(e.target.value)) {
                const id = e.target.value;
                setState((s) => activate(s, id));
              }
            }}
          >
            <option value="">{ko ? "패널 열기" : "Open a panel"}</option>
            {panelIds.map((id) => (
              <option key={id} value={id}>
                {label(id)}
              </option>
            ))}
          </Select>
        </Label>
        {children}
      </div>
      {state.active && (
        <aside className="workbench-tools" aria-label={ko ? "작업 패널 탭" : "Work panel tabs"}>
          <nav role="tablist" aria-label={ko ? "열려 있는 패널" : "Open panels"}>
            {state.tabs.map((id) => (
              <Button
                key={id}
                role="tab"
                aria-selected={state.active === id}
                onClick={() => setState((s) => activate(s, id))}
              >
                {label(id)}
              </Button>
            ))}
          </nav>
          <Button
            variant="ghost"
            onClick={() => {
              const active = state.active;
              if (active) setState((s) => closeTab(s, active));
            }}
          >
            {ko ? "현재 패널 닫기" : "Close current panel"}
          </Button>
          <section
            role="tabpanel"
            key={state.active}
            data-panel={state.active}
            aria-label={label(state.active)}
          >
            {render(state.active)}
          </section>
        </aside>
      )}
    </div>
  );
}
