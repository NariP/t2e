export function panelMaximum(workspace: number, sidebar: number) {
  return Math.max(320, workspace - sidebar - 320);
}
export function panelWidth(requested: number, workspace: number, sidebar: number) {
  if (workspace <= 800) return workspace;
  return Math.max(
    320,
    Math.min(Number.isFinite(requested) ? requested : 440, panelMaximum(workspace, sidebar)),
  );
}
