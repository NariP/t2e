import { type BotView, useBotViewOfChat, useSyncedProjects } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { BotTaskBoard } from "./bot-task-board";
import { SwarmBoardPanel } from "./swarm-board-panel";

type BotBoardProps = { bot: NonNullable<BotView["bot"]>; sessions: BotView["sessions"] };

function BotBoard({ bot, sessions }: BotBoardProps) {
  const projects = useSyncedProjects();
  return (
    <div className="tool-pane">
      <h2>{bot.name} 작업 보드</h2>
      <BotTaskBoard
        bot={bot}
        sessions={sessions}
        projects={projects}
        onOpen={(s) => openCaptureSource({ sessionId: s.id, messageId: "" })}
        empty="아직 task가 없어요. 대화에서 일을 말하면 봇이 프로젝트에 맡겨요."
      />
    </div>
  );
}

export function BoardPanel({ scope }: { scope: string }) {
  const thread = scope.split(":")[3] ?? "";
  const work = useBotViewOfChat(thread);
  if (work.bot) return <BotBoard bot={work.bot} sessions={work.sessions} />;
  return <SwarmBoardPanel scope={scope} />;
}
