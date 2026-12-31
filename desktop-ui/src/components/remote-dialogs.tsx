import { GenerationPanel } from "@/features/creative/Studio";
import { type Text, useText } from "@/features/organizations/language";
import type { Project, Session } from "@/lib/workspace";
import { useState } from "react";
import { WorkflowList } from "./chat-blocks/workflow-list";
import { ResumeSessionPicker } from "./resume-session-picker";
import { TaskPanel } from "./task-list/panel";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

export type PhoneDialog = "create" | "workflow" | "resume" | "tasks";

const titles = (t: Text): Record<PhoneDialog, string> => ({
  create: t("Creation status", "생성 현황"),
  workflow: t("Workflow", "워크플로우"),
  resume: t("Resume a chat", "대화 이어하기"),
  tasks: "task",
});

type Scope = {
  sessionId: string;
  projectId: string;
  org: string;
  canExecute: boolean;
  sessions: Session[];
  projects: Project[];
  onResume: (session: Session) => void | Promise<void>;
  onClose: () => void;
};

function DialogBody({ kind, scope }: { kind: PhoneDialog; scope: Scope }) {
  switch (kind) {
    case "create":
      return (
        <GenerationPanel
          key={scope.sessionId}
          thread={scope.sessionId}
          writable={scope.canExecute}
          close={scope.onClose}
        />
      );
    case "workflow":
      return (
        <WorkflowList
          thread={scope.sessionId}
          org={scope.org}
          projectId={scope.projectId}
          canExecute={scope.canExecute}
        />
      );
    case "resume":
      return (
        <ResumeSessionPicker
          sessions={scope.sessions}
          projects={scope.projects}
          onOpen={scope.onResume}
        />
      );
    case "tasks":
      return <TaskPanel projectId={scope.projectId} sessionId={scope.sessionId} />;
  }
}

export function RemoteDialogs({ open, ...scope }: Scope & { open: PhoneDialog | null }) {
  const t = useText();
  const [shown, setShown] = useState(open);
  if (open && open !== shown) setShown(open);
  return (
    <Dialog
      open={!!open}
      onOpenChange={(next) => {
        if (!next) scope.onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{shown ? titles(t)[shown] : ""}</DialogTitle>
        </DialogHeader>
        {open && <DialogBody kind={open} scope={scope} />}
      </DialogContent>
    </Dialog>
  );
}
