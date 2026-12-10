export interface SpeechEvent {
  id: string;
  state: string;
  text: string;
  message?: string;
}
export function transcription(change: (text: string) => void) {
  let session: { id: string; base: string } | null = null;
  return {
    active: () => session?.id ?? null,
    start(id: string, base: string) {
      session = { id, base };
    },
    receive(event: SpeechEvent) {
      if (!session || event.id !== session.id) return;
      if (event.state === "cancelled") change(session.base);
      if (["listening", "stopping", "done"].includes(event.state) && event.text) {
        const gap = session.base && !/\s$/u.test(session.base) ? " " : "";
        change(`${session.base}${gap}${event.text}`);
      }
      if (["error", "cancelled", "done"].includes(event.state)) session = null;
    },
  };
}
