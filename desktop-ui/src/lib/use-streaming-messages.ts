import { useEffect, useState } from "react";
import { createMessageRevealer } from "./streaming-messages";
import type { Session } from "./workspace";
export function useStreamingMessages(target: Session["messages"], animate = true) {
  const [shown, setShown] = useState(target);
  const [reveal] = useState(() => createMessageRevealer(target));
  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const next = reveal(target, !animate || document.hidden || reduced.matches);
      setShown(next);
      if (next !== target) timer = setTimeout(tick, 32);
    };
    tick();
    return () => clearTimeout(timer);
  }, [target, reveal, animate]);
  return shown;
}
