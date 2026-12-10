export type Side = 0 | 1;
export type PaneState = { tabs: [string[], string[]]; active: [string, string]; focus: Side };
export const transferType = "application/x-t2e-conversation";
export function startPanes(id: string): PaneState {
  return { tabs: [[id], []], active: [id, ""], focus: 0 };
}
export function activatePane(state: PaneState, id: string, place?: Side): PaneState {
  const known = state.tabs.findIndex((rows) => rows.includes(id));
  const side = place ?? (known < 0 ? state.focus : (known as Side));
  if (state.focus === side && state.active[side] === id) return state;
  const tabs: [string[], string[]] = [[...state.tabs[0]], [...state.tabs[1]]];
  const active: [string, string] = [...state.active];
  if (known !== -1 && known !== side) {
    const previous = known as Side;
    tabs[previous] = tabs[previous].filter((v) => v !== id);
    if (active[previous] === id) active[previous] = tabs[previous].at(-1) ?? "";
  }
  if (!tabs[side].includes(id)) tabs[side].push(id);
  active[side] = id;
  return { tabs, active, focus: side };
}
export function closePane(state: PaneState): PaneState {
  const side = state.focus;
  const other: Side = side === 0 ? 1 : 0;
  const tabs: [string[], string[]] = [[...state.tabs[0]], [...state.tabs[1]]];
  tabs[side] = tabs[side].filter((v) => v !== state.active[side]);
  const active: [string, string] = [...state.active];
  active[side] = tabs[side].at(-1) ?? "";
  return { tabs, active, focus: active[side] ? side : other };
}
