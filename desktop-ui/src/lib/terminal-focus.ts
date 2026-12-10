import { signals } from "./signals";
const requested = new Map<string, string>();
export function requestTerminalFocus(projectId: string, id: string) {
  requested.set(projectId, id);
  signals.terminalFocus.send();
}
export function takeTerminalFocus(projectId: string, ids: string[]) {
  const id = requested.get(projectId);
  if (!id || !ids.includes(id)) return undefined;
  requested.delete(projectId);
  return id;
}
