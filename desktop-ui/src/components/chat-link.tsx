import { ErrorLine } from "@/components/ui/error-line";
import { type BotRow, currentBots, scopeProjects, sessionIndex } from "@/lib/bots";
import { chatLinkTarget, chatWebUrl, linkOrg, profilePrompt } from "@/lib/chat-link";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { type Project, call, remoteWorkspace } from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { isTauri } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";
import { LinkProfiles } from "./link-profiles";
import { notify } from "./ui/toast";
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
    const session = sessionId ? sessionIndex(data.sessions).get(sessionId) : undefined;
    const botId = session?.botId;
    const project = projectId || session?.projectId;
    const bot = botId ? bots.find((b) => b.id === botId) : undefined;
    const botOrgs = botOrganizations(bot, data.projects);
    return linkOrg(
      tag,
      data.projects.find((p) => p.id === project)?.org ||
        (!project ? scope.split(":")[0] : undefined),
      botOrgs,
    );
  };
  const [error, setError] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const pending = useRef(false);
  const url = chatWebUrl(href);
  if (!url) return <span>{children}</span>;
  const external = (org: string) => {
    if (pending.current) return;
    pending.current = true;
    setChoice(null);
    setError("");
    void call("browser_action", {
      action: "external",
      org,
      tab: crypto.randomUUID(),
      url,
      bounds: null,
      hidden: null,
    })
      .then((result) => {
        if (result?.notice) notify(result.notice);
      })
      .catch((e) => {
        const prompt = profilePrompt(e);
        if (prompt) setChoice(org);
        setError(
          prompt ?? errorMessage(e, { en: "Couldn't open the link.", ko: "링크를 열지 못했어요." }),
        );
      })
      .finally(() => {
        pending.current = false;
      });
  };
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    const org = orgNow();
    if (chatLinkTarget(event.metaKey, remoteWorkspace) === "in-app") {
      event.preventDefault();
      setError("");
      signals.openChatLink.send({ url, org });
    } else if (isTauri()) {
      event.preventDefault();
      external(org);
    }
  };
  return (
    <>
      <a href={url} target="_blank" rel="noopener noreferrer" title={title} onClick={open}>
        {children}
      </a>
      {error && (
        <ErrorLine>
          {error}
          {choice !== null && <LinkProfiles org={choice} onSelected={() => external(choice)} />}
        </ErrorLine>
      )}
    </>
  );
}
