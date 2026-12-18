import { attempt } from "@/lib/attempt";
import { useOrganizations } from "@/lib/orgs";
import { useCallback, useEffect, useState } from "react";
import { ErrorLine } from "../ui/error-line";
import { Select } from "../ui/select";
import { type Risk, type Run, WorkflowCard, request, riskText } from "./workflow";
import { FlowButton } from "./workflow-flow";
import { AutoSwitch } from "./workflow-parts";
type Item = {
  id: string;
  title: string;
  auto: boolean;
  risks: Risk[];
  canToggle: boolean;
  run?: Run;
};
export function WorkflowList({
  thread,
  org,
  projectId,
  canExecute,
}: {
  thread: string;
  org?: string;
  projectId: string;
  canExecute: boolean;
}) {
  const organizations = useOrganizations();
  const [selected, setSelected] = useState("");
  const chosen = org && org !== "all" ? org : selected || organizations[0]?.id;
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [problem, setProblem] = useState<unknown>(null);
  const refresh = useCallback(async () => {
    if (!thread || !chosen) return;
    await attempt(async () => {
      setItems(
        (await request<{ workflows: Item[] }>(thread, { action: "list", org: chosen })).workflows,
      );
      setProblem(null);
    }, setProblem);
  }, [thread, chosen]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <section className="tool-pane" aria-label="워크플로우">
      <h2>워크플로우</h2>
      {(!org || org === "all") && chosen && (
        <Select
          label="조직"
          value={chosen}
          onValueChange={setSelected}
          options={organizations.map(({ id, name }) => ({ value: id, label: name }))}
        />
      )}

      {items.map((item) => (
        <article key={item.id} className="tool-card">
          {item.run ? (
            <WorkflowCard
              key={item.run.id}
              id={item.run.id}
              initial={item.run}
              thread={thread}
              projectId={projectId}
              canExecute={canExecute}
            />
          ) : (
            <>
              <strong>{item.title}</strong>
              <FlowButton
                title={item.title}
                load={() => request(thread, { action: "flow", id: item.id, org: chosen })}
              />
              <AutoSwitch
                auto={item.auto}
                disabled={!canExecute || !item.canToggle || busy}
                onChange={() => {
                  const flip = (auto: boolean) =>
                    setItems((current) =>
                      current.map((row) => (row.id === item.id ? { ...row, auto } : row)),
                    );
                  setBusy(true);
                  flip(!item.auto);
                  void attempt(
                    async () => {
                      await request(thread, {
                        action: "auto",
                        id: item.id,
                        org: chosen,
                        enabled: !item.auto,
                      });
                      setProblem(null);
                    },
                    (error) => {
                      flip(item.auto);
                      setProblem(error);
                    },
                  ).finally(() => setBusy(false));
                }}
              />
              {item.risks.length > 0 && <p>{riskText(item.risks)}</p>}
            </>
          )}
        </article>
      ))}
      {!problem && items.length === 0 && <p>저장된 워크플로우가 없어요.</p>}
      <ErrorLine failed="워크플로우를 읽지 못했어요." error={problem} />
    </section>
  );
}
