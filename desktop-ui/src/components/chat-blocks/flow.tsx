import { useText } from "@/features/organizations/language";
import { type BotRow, refreshBots, useWorkspacePart } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { remoteWorkspace } from "@/lib/workspace";
import { BotFlows as Plans } from "../../features/workspace/BotFlows";
type Props = {
  thread: string;
  id?: string;
  canExecute: boolean;
  projects: { id: string; name: string }[];
  runner?: string;
};
function FlowPanel({ thread, id, canExecute, projects, runner }: Props) {
  const t = useText();
  if (!thread || remoteWorkspace)
    return (
      <p>
        {t(
          "Open the flow in a bot chat in the Mac app.",
          "Mac 앱의 봇 대화에서 플로우를 열어 주세요.",
        )}
      </p>
    );
  return (
    <Plans
      key={thread}
      thread={thread}
      selectedFlow={id}
      readOnly={!canExecute}
      projects={projects}
      options={{ runner: runner ?? "claude", model: "", effort: null }}
      onOpen={(_project, sessionId) => openCaptureSource({ sessionId, messageId: "" })}
      onChange={async () => refreshBots()}
    />
  );
}
export function ChatFlow({
  id,
  thread,
  canExecute,
}: { id: string; thread: string; canExecute: boolean }) {
  const projects = useWorkspacePart((d) => d.projects);
  return <FlowPanel id={id} thread={thread} projects={projects ?? []} canExecute={canExecute} />;
}
export function BotFlows({
  bot,
  projects,
  canExecute,
}: { bot: BotRow; projects: { id: string; name: string }[]; canExecute: boolean }) {
  if (!bot.chatSessionId) return null;
  return (
    <FlowPanel
      thread={bot.chatSessionId}
      runner={bot.provider}
      projects={projects}
      canExecute={canExecute}
    />
  );
}
