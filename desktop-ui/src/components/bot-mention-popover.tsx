import { type BotRow, mentionOf } from "@/lib/bots";
import { Item } from "./ui/rows";

export function BotMentionPopover({
  bots,
  onPick,
}: {
  bots: readonly BotRow[];
  onPick: (bot: BotRow) => void;
}) {
  if (!bots.length) return null;
  return (
    <div className="slash-menu mention-menu" aria-label="봇 부르기">
      {bots.map((b) => (
        <Item size="sm" type="button" key={b.id} onClick={() => onPick(b)}>
          <span>
            <strong>{mentionOf(b.name)}</strong>
            <small>{(b.responsibility.split("\n")[0] ?? "").slice(0, 60)}</small>
          </span>
        </Item>
      ))}
    </div>
  );
}
