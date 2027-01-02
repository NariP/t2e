import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import type { WorkflowListItem } from "@/lib/ipc.generated";
import { useOrganizations } from "@/lib/orgs";
import { useCallback, useEffect, useState } from "react";
import { ErrorLine } from "../ui/error-line";
import { Select } from "../ui/select";
import {
  type Run,
  WorkflowCard,
  readFlow,
  readRisks,
  readRun,
  request,
  riskText,
} from "./workflow";
import { FlowButton } from "./workflow-flow";
import { AutoSwitch } from "./workflow-parts";
type Item = Omit<WorkflowListItem, "risks" | "run"> & {
  risks: ReturnType<typeof readRisks>;
  run: Run | null;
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
  const t = useText();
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
        (await request(thread, { action: "list", org: chosen })).workflows.map((item) => ({
          ...item,
          risks: readRisks(item.risks),
          run: item.run ? readRun(item.run) : null,
        })),
      );
      setProblem(null);
    }, setProblem);
  }, [thread, chosen]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <section className="tool-pane" aria-label={t("Workflow", "워크플로우")}>
      <h2>{t("Workflow", "워크플로우")}</h2>
      {(!org || org === "all") && chosen && (
        <Select
          label={t("Organization", "조직")}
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
                load={() => readFlow(thread, { id: item.id, org: chosen ?? "" })}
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
      {!problem && items.length === 0 && (
        <p>{t("No saved workflows.", "저장된 워크플로우가 없어요.")}</p>
      )}
      <ErrorLine
        failed={t("Couldn't read the workflows.", "워크플로우를 읽지 못했어요.")}
        error={problem}
      />
    </section>
  );
}
