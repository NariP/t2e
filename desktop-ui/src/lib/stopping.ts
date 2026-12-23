type EscapeState = { composing: boolean; menuOpen: boolean; editing: boolean; running: boolean };
export type EscapeAction = "ignore" | "menu" | "cancelEdit" | "stop";

export function escapeAction(state: EscapeState): EscapeAction {
  if (state.composing) return "ignore";
  if (state.menuOpen) return "menu";
  if (state.editing) return "cancelEdit";
  return state.running ? "stop" : "ignore";
}

const ids = new Set<string>();
const listeners = new Set<() => void>();
function change(id: string, on: boolean) {
  if (ids.has(id) === on) return;
  if (on) ids.add(id);
  else ids.delete(id);
  for (const listener of listeners) listener();
}
export const stopping = {
  has: (id: string) => ids.has(id),
  mark: (id: string) => change(id, true),
  clear: (id: string) => change(id, false),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

type Conversation = {
  status: string;
  messages: readonly { role: string; text: string; internal?: boolean }[];
};
export function unansweredRequest(session?: Conversation, sending?: string) {
  if (!session || !["running", "queued"].includes(session.status)) return undefined;
  const last = session.messages.at(-1);
  if (!last) return sending;
  return last.role === "user" && !last.internal ? last.text : undefined;
}
export async function requestStop<T>(id: string, stop: () => Promise<T>) {
  stopping.mark(id);
  try {
    return await stop();
  } catch (error) {
    stopping.clear(id);
    throw error;
  }
}
