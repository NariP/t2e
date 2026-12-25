import { useText } from "@/features/organizations/language";
import { botState, openBotPage, useBotView } from "@/lib/bots";
import { ArrowRight } from "lucide-react";
import { BotLiveAvatar } from "../bot-roster";
import { Item } from "../ui/rows";
export function ChatHandoff({ botId }: { botId: string }) {
  const t = useText();
  const data = useBotView(botId);
  const bot = data.bot;
  if (!bot)
    return (
      <div className="chat-block">
        <output>
          {data.loaded
            ? t("Couldn't find the bot it was handed to.", "넘긴 봇을 찾지 못했어요.")
            : t("Loading…", "불러오는 중…")}
        </output>
      </div>
    );
  const state = botState(bot, data.sessions, t);
  return (
    <Item
      variant="outline"
      type="button"
      className="chat-block handoff-block"
      onClick={() => openBotPage(bot.id)}
      aria-label={t("Open {name} chat", "{name} 대화 열기", { name: bot.name })}
    >
      <BotLiveAvatar bot={bot} size={28} />
      <span className="handoff-text">
        <strong>{t("Handed to {name}", "{name}에 넘겼어요", { name: bot.name })}</strong>
        <small>{state.line}</small>
      </span>
      <ArrowRight size={16} aria-hidden="true" />
    </Item>
  );
}
