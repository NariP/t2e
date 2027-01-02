import { type Text, useText } from "@/features/organizations/language";
import { optionalRead } from "@/lib/error-text";
import { poll } from "@/lib/workspace";
import { CircleSlash, Hourglass, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
type Item = {
  id: string;
  targetTitle: string;
  status: "pending" | "answering" | "cancelled";
  targetBusy: boolean;
  question: string;
  error?: string | null;
};
function inquiryStatus(t: Text, i: Item) {
  const who = i.targetTitle || t("Another chat", "다른 대화");
  if (i.status === "answering")
    return {
      Icon: Loader2,
      text: t('Looking for an answer in the "{who}" history…', '"{who}" 기록에서 답을 찾는 중…', {
        who,
      }),
    };
  if (i.status === "pending")
    return {
      Icon: Hourglass,
      text: i.targetBusy
        ? t(
            'The "{who}" chat is busy, so it will be asked when it\'s done',
            '"{who}" 대화가 일하는 중이라, 끝나면 물어볼게요',
            { who },
          )
        : t('Waiting for a turn to ask "{who}"', '"{who}"에 물어볼 차례를 기다리는 중', { who }),
    };
  const canceled = t(
    'The question sent to "{who}" was canceled',
    '"{who}"에 보낸 문의가 취소됐어요',
    {
      who,
    },
  );
  return {
    Icon: CircleSlash,
    text: i.error ? `${canceled} · ${i.error}` : canceled,
  };
}
export function InquiryProgress({ sessionId }: { sessionId?: string }) {
  const t = useText();
  const [items, setItems] = useState<Item[]>([]);
  const [shownFor, setShownFor] = useState(sessionId);
  if (shownFor !== sessionId) {
    setShownFor(sessionId);
    setItems([]);
  }
  useEffect(() => {
    if (!sessionId) return;
    let stop = false;
    let timer = 0;
    const tick = async () => {
      await optionalRead(async () => {
        const r = await poll("inquiry_progress", { sessionId });
        if (!stop) setItems(r);
      });
      if (!stop) timer = window.setTimeout(tick, document.hidden ? 30000 : 4000);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [sessionId]);
  if (!items.length) return null;
  return (
    <output data-block="div" className="inquiry-progress" aria-live="polite">
      {items.map((i) => {
        const { Icon, text } = inquiryStatus(t, i);
        return (
          <div key={i.id} className={`inquiry-progress-row is-${i.status}`} title={i.question}>
            <Icon size={13} className={i.status === "answering" ? "spin" : undefined} />
            <span>{text}</span>
          </div>
        );
      })}
    </output>
  );
}
