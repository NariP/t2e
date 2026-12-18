import { rowKey } from "./live-reply.ts";
import type { Session } from "./workspace";
type Messages = Session["messages"];
export function advanceMessages(shown: Messages, target: Messages): Messages {
  const previous = new Map(shown.map((m) => [rowKey(m), m]));
  const lastUser = target.reduce((last, m, index) => (m.role === "user" ? index : last), -1);
  let pending = false;
  const result = target.map((m, index) => {
    if (m.role !== "assistant" || lastUser < 0 || index < lastUser) return m;
    const old = previous.get(rowKey(m))?.text ?? "";
    if (!m.text.startsWith(old)) return m;
    const rest = Array.from(m.text.slice(old.length));
    if (!rest.length) return m;
    const step = Math.max(4, Math.ceil(rest.length / 5));
    if (step >= rest.length) return m;
    pending = true;
    return { ...m, text: old + rest.slice(0, step).join("") };
  });
  return pending ? result : target;
}

export function createMessageRevealer(initial: Messages) {
  const displayed = new Map(initial.map((m) => [rowKey(m), m]));
  return (target: Messages, immediate = false): Messages => {
    const next = immediate ? target : advanceMessages([...displayed.values()], target);
    for (const message of next) displayed.set(rowKey(message), message);
    return next;
  };
}
