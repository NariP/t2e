import type { Provider } from "@/lib/providers";
import { useSyncExternalStore } from "react";
import { onHostEvent } from "./host-events";
import type { JournalEntry } from "./journal-view";
import { readRecords, watchRecords } from "./records";
import { signals } from "./signals";
import { nativeWorkspace, poll } from "./workspace";
export type RecordSource = { sessionId: string; messageId: string; text?: string };
export type SavedRoutine = {
  purpose?: "reminder" | "task";
  id: string;
  spaceId: string;
  sessionId?: string | null;
  name: string;
  provider: Provider;
  prompt: string;
  model: string | null;
  effort: string | null;
  nextRun: string;
  repeat: string;
  enabled: boolean;
  lastStatus: string | null;
  lastSession: string | null;
  afterRoutine?: string | null;
  source?: RecordSource;
  [key: string]: unknown;
};
type LegacySavedRoutine = SavedRoutine & {
  projectId?: string;
  targetSessionId?: string | null;
};

function normalizeRoutines(rows: LegacySavedRoutine[]): SavedRoutine[] {
  return rows.map(({ projectId, targetSessionId, ...row }) => ({
    ...row,
    spaceId: row.spaceId ?? projectId ?? "",
    sessionId: row.sessionId === undefined ? targetSessionId : row.sessionId,
  }));
}

type State = { entries: JournalEntry[]; routines: SavedRoutine[]; ready: boolean; error: string };
let state: State = { entries: [], routines: [], ready: false, error: "" };
const listeners = new Set<() => void>();
let unwatch: (() => void) | undefined;
let flight: Promise<void> | undefined;
let rerun = false;
export function refreshCapture() {
  if (flight) {
    rerun = true;
    return flight;
  }
  flight = (async () => {
    const results = await Promise.allSettled([
      readRecords<JournalEntry[]>("journal", []),
      nativeWorkspace
        ? poll("list_routines")
        : readRecords<LegacySavedRoutine[]>("routines", []).then(normalizeRoutines),
    ]);
    const [journal, routines] = results;
    const next: State = {
      entries: journal.status === "fulfilled" ? journal.value : state.entries,
      routines: routines.status === "fulfilled" ? routines.value : state.routines,
      ready: true,
      error: results
        .filter((r) => r.status === "rejected")
        .map((r) => String(r.reason))
        .join(" · "),
    };
    if (JSON.stringify(next) !== JSON.stringify(state)) {
      state = next;
      for (const fn of listeners) fn();
    }
  })().finally(() => {
    flight = undefined;
    if (rerun && listeners.size) {
      rerun = false;
      void refreshCapture();
    }
  });
  return flight;
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1) {
    void refreshCapture();
    const a = watchRecords("journal", () => void refreshCapture());
    const b = signals.recordsChange.on((kind) => {
      if (kind === "routines") void refreshCapture();
    });
    const routineChanges = (["t2e:routines", "t2e:routine-error", "t2e:jobs"] as const).map(
      (name) => onHostEvent(name, () => void refreshCapture()),
    );
    unwatch = () => {
      a();
      b();
      for (const stop of routineChanges) stop();
    };
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      unwatch?.();
      unwatch = undefined;
    }
  };
}
export const useCaptureRecords = () => useSyncExternalStore(subscribe, () => state);
export type CaptureRequest = {
  view: "todo" | "memo" | "reminders" | "recent";
  id?: string;
  readOnly?: boolean;
  tag?: string;
};
export function openCapture(request: CaptureRequest) {
  signals.captureOpen.send(request);
}
let sourceTarget: RecordSource | undefined;
export function captureSourceTarget() {
  return sourceTarget;
}
export function clearCaptureSource() {
  sourceTarget = undefined;
}
export function openCaptureSource(source: RecordSource) {
  sourceTarget = source;
  signals.captureSource.send(source);
  if (!source.messageId) sourceTarget = undefined;
}
export function belongsToMessage(
  item: { source?: RecordSource; receipts?: RecordSource[] },
  sessionId: string,
  messageId: string,
) {
  return [item.source, ...(item.receipts || [])].some(
    (s) => s?.messageId === messageId && (!s.sessionId || s.sessionId === sessionId),
  );
}
