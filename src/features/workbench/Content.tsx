import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import ArtifactsPanel from "../artifacts/ArtifactsPanel";
import { McpPanel } from "../artifacts/McpPanel";
import { BotPanel } from "../bots/BotPanel";
import BrowserPanel from "../browser/Panel";
import JobsPanel from "../jobs/Panel";
import { Journal } from "../journal/Journal";
import { BrowserConnections } from "../onboarding/Onboarding";
import type { Language, RunnerId } from "../onboarding/model";
import { KeyEditor } from "../organizations/Panel";
import Preferences from "../organizations/PreferencesPanel";
import { ProjectGit } from "../organizations/ProjectGit";
import { ProjectProcesses } from "../organizations/ProjectProcesses";
import RemotePanel from "../remote/Panel";
import { ProjectOutputs } from "../storage/ProjectOutputs";
import StoragePanel from "../storage/StoragePanel";
import { UsagePanel } from "../usage/Panel";
import { Assignments } from "../workspace/Assignments";
import { Memories } from "../workspace/Memories";
import { MutualReview } from "../workspace/MutualReview";
import { ResumeConversation } from "../workspace/ResumeConversation";
import { SkillManager } from "../workspace/SkillManager";
import type { Bot, Project } from "../workspace/api";
import { InstalledTool, isInstalledTool } from "./InstalledTool";
import type { PanelId } from "./panels";
interface Props {
  panel: PanelId;
  thread: string;
  language: Language;
  org: string | null;
  project?: string;
  bot?: Bot;
  projects: Project[];
  runner: RunnerId;
  model: string;
  effort: string;
  archived: boolean;
  send: (s: string) => Promise<unknown>;
  attach: (s: string) => void;
  onChange: () => Promise<void>;
  onOpen: (space: string, id: string) => void;
}
export function WorkbenchContent(p: Props) {
  const { panel, thread, language, project, org } = p;
  const ko = language === "ko";
  const [title, setTitle] = useState("");
  if (isInstalledTool(panel)) return <InstalledTool key={panel} id={panel} ko={ko} />;
  const needsProject = (
    <p>{ko ? "프로젝트 대화에서 열 수 있습니다." : "Open this panel in a project conversation."}</p>
  );
  switch (panel) {
    case "mcp":
      return <McpPanel />;
    case "terminal":
      return project ? (
        <ProjectProcesses
          thread={thread}
          language={language}
          proposal={null}
          reset={() => {}}
          attach={p.attach}
        />
      ) : (
        needsProject
      );
    case "chrome":
      return <BrowserConnections />;
    case "gmail":
    case "google-calendar":
      return (
        <ArtifactsPanel
          ko={ko}
          initialService={panel === "gmail" ? "googleGmail" : "googleCalendar"}
        />
      );
    case "vault-add":
      return <KeyEditor />;
    case "rename":
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) void p.send(`/rename ${title.trim()}`);
          }}
        >
          <Label>
            {ko ? "새 대화 이름" : "New conversation title"}
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Label>
          <Button type="submit" disabled={p.archived || !title.trim()}>
            {ko ? "이름 변경" : "Rename"}
          </Button>
        </form>
      );
    case "resume":
      return <ResumeConversation id={thread} ko={ko} onOpen={p.onOpen} />;
    case "compact":
      return (
        <Button disabled={p.archived} onClick={() => void p.send("/compact")}>
          {ko ? "이 대화 압축" : "Compact this conversation"}
        </Button>
      );
    case "status":
    case "usage":
      return <UsagePanel language={language} />;
    case "remote-control":
      return <RemotePanel language={language} />;
    case "todo":
    case "journal":
      return <Journal org={org} project={project} ko={ko} onOpen={p.onOpen} />;
    case "browser":
      return <BrowserPanel language={language} />;
    case "agents":
      return <JobsPanel language={language} />;
    case "skills":
      return <SkillManager project={project ?? null} runner={p.runner} ko={ko} />;
    case "review":
      return project ? <MutualReview id={thread} ko={ko} onDone={p.onChange} /> : needsProject;
    case "changes":
      return project ? <ProjectGit thread={thread} language={language} expanded /> : needsProject;
    case "memory":
      return project ? <Memories space={project} ko={ko} /> : needsProject;
    case "artifacts":
      return project ? (
        <ProjectOutputs project={project} language={language} expanded />
      ) : (
        needsProject
      );
    case "settings":
      return <Preferences language={language} />;
    case "bot":
      return org ? (
        <BotPanel
          org={org}
          bot={p.bot}
          projects={p.projects}
          language={language}
          onChange={p.onChange}
        />
      ) : (
        <p>{ko ? "조직을 선택하세요." : "Choose an organization."}</p>
      );
    case "tasks":
      return (
        <Assignments
          id={thread}
          org={org}
          projects={p.projects}
          ko={ko}
          runner={p.runner}
          model={p.model}
          effort={p.effort}
          onDone={p.onChange}
          onOpen={p.onOpen}
        />
      );
    case "storage":
      return <StoragePanel language={language} />;
  }
}
