import { create } from "zustand";
export type TaskPanelTarget = { botId?: string; groupId?: string; nonce: number };
const useTarget = create<TaskPanelTarget>(() => ({ nonce: 0 }));
export function showTaskPanel(next: { botId: string; groupId?: string }) {
  useTarget.setState((old) => ({ ...next, nonce: old.nonce + 1 }), true);
}
export function useTaskPanelTarget() {
  return useTarget();
}
