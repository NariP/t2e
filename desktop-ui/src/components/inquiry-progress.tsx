import { attempt } from "@/lib/attempt";
import { poll } from "@/lib/workspace";
import { CircleSlash, Hourglass, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
type Item = {
  id: string;
  targetTitle: string;
  status: "pending" | "answering" | "cancelled";
  targetBusy: boolean;
  question: string;
  createdAt: string;
  error?: string | null;
};
export function InquiryProgress({ sessionId }: { sessionId?: string }) {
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
      await attempt(
        async () => {
          const r = await poll<Item[]>("inquiry_progress", { sessionId });
          if (!stop) setItems(r);
        },
        () => {},
      );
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
        const who = i.targetTitle || "다른 대화";
        const [Icon, text] =
          i.status === "answering"
            ? [Loader2, `"${who}" 기록에서 답을 찾는 중…`]
            : i.status === "pending"
              ? [
                  Hourglass,
                  i.targetBusy
                    ? `"${who}" 대화가 일하는 중이라, 끝나면 물어볼게요`
                    : `"${who}"에 물어볼 차례를 기다리는 중`,
                ]
              : [CircleSlash, `"${who}"에 보낸 문의가 취소됐어요${i.error ? ` · ${i.error}` : ""}`];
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
