import { create } from "zustand";
const useAccess = create(() => ({ viewOnly: false }));
export function setTaskViewOnly(viewOnly: boolean) {
  useAccess.setState({ viewOnly });
}
export function useTaskViewOnly() {
  return useAccess((state) => state.viewOnly);
}
