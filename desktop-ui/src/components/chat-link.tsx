import { type BotRow, currentBots, scopeProjects, sessionIndex } from "@/lib/bots";
import { chatLinkTarget, chatWebUrl, linkOrg } from "@/lib/chat-link";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { type Project, call, remoteWorkspace } from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { isTauri } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useState } from "react";
import { useWorkbench } from "./workbench";

function botOrganizations(bot: BotRow | undefined, projects: Project[]) {
  if (!bot || bot.scope?.kind === "all") return [];
  if (bot.scope?.kind === "orgs") return bot.scope.orgs;
  return scopeProjects(bot, projects).map((project) => project.org);
}
export function ChatLink({
  href,
  children,
  title,
  projectId,
  sessionId,
  org: tag,
}: {
  href?: string;
  children?: ReactNode;
  title?: string;
  projectId?: string;
  sessionId?: string;
  org?: string;
}) {
  const { scope } = useWorkbench();
  const orgNow = () => {
    const data = workspaceStore.getSnapshot().data;
    const bots = currentBots();
    const botId = sessionId ? sessionIndex(data.sessions).get(sessionId)?.botId : undefined;
    const bot = botId ? bots.find((b) => b.id === botId) : undefined;
    const botOrgs = botOrganizations(bot, data.projects);
    return linkOrg(
      tag,
      data.projects.find((p) => p.id === projectId)?.org ||
        (!projectId ? scope.split(":")[0] : undefined),
      botOrgs,
    );
  };
  const [error, setError] = useState("");
  const url = chatWebUrl(href);
  if (!url) return <span>{children}</span>;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    setError("");
    const org = orgNow();
    if (chatLinkTarget(event.metaKey, remoteWorkspace) === "in-app") {
      event.preventDefault();
      signals.openChatLink.send({ url, org });
    } else if (isTauri()) {
      event.preventDefault();
      void call("browser_action", {
        action: "external",
        org,
        tab: crypto.randomUUID(),
        url,
        bounds: null,
        hidden: null,
      }).catch((e) => setError(errorMessage(e, "링크를 열지 못했어요.")));
    }
  };
  return (
    <>
      <a href={url} target="_blank" rel="noopener noreferrer" title={title} onClick={open}>
        {children}
      </a>
      {error && (
        <span role="alert" data-inline="small">
          {error}
        </span>
      )}
    </>
  );
}
