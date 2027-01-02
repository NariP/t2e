import { create } from "zustand";
export type TaskPanelTarget = {
  botId?: string;
  projectId?: string;
  groupId?: string;
  from?: string;
  nonce: number;
};
const useTarget = create<TaskPanelTarget>(() => ({ nonce: 0 }));
export function showTaskPanel(next: Omit<TaskPanelTarget, "nonce">) {
  useTarget.setState((old) => ({ ...next, nonce: old.nonce + 1 }), true);
}
export function useTaskPanelTarget() {
  return useTarget();
}
