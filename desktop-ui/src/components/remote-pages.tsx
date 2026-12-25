import { useText } from "@/features/organizations/language";
import type { Project } from "@/lib/workspace";
import { Suspense, lazy } from "react";
import { ProjectContextPanel } from "./project-context-panel";
import "@/utility-pages.css";

const JournalPanel = lazy(() =>
  import("./journal-panel").then((m) => ({ default: m.JournalPanel })),
);
const RoutinesPanel = lazy(() =>
  import("./routines-panel").then((m) => ({ default: m.RoutinesPanel })),
);

export const REMOTE_SIDE_PAGES = ["memory", "journal", "routines"] as const;
export type RemoteSidePageId = (typeof REMOTE_SIDE_PAGES)[number];

type Props = {
  page: RemoteSidePageId;
  project?: Project;
  canEdit: boolean;
  onSession: (sessionId: string) => void;
};

function MemoryPage({ project, canEdit }: Pick<Props, "project" | "canEdit">) {
  const t = useText();
  if (!project || project.assistant)
    return <p>{t("Choose a project first.", "프로젝트를 먼저 선택해 주세요.")}</p>;
  return (
    <ProjectContextPanel
      key={project.id}
      scope={`${project.org}:project:${project.id}`}
      kind="memory"
      canEdit={canEdit}
    />
  );
}

export function RemoteSidePage({ page, project, canEdit, onSession }: Props) {
  const t = useText();
  switch (page) {
    case "memory":
      return (
        <section className="remote-memories">
          <MemoryPage project={project} canEdit={canEdit} />
        </section>
      );
    case "journal":
      return (
        <section>
          <Suspense fallback={<output>{t("Loading the journal…", "일지를 불러오는 중…")}</output>}>
            <JournalPanel org="all" readOnly={!canEdit} />
          </Suspense>
        </section>
      );
    case "routines":
      return (
        <section className="utility-page px-5 py-6">
          <Suspense fallback={<output>{t("Loading routines…", "루틴을 불러오는 중…")}</output>}>
            <RoutinesPanel
              org="all"
              canEdit={canEdit}
              confirmRemoval
              onProject={(seed) => {
                if (seed.sessionId) onSession(seed.sessionId);
              }}
            />
          </Suspense>
        </section>
      );
  }
}
