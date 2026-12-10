import { Compose } from "../features/deployments/Compose";
export function ServerDeployment({
  org,
  target,
  canExecute,
}: { org: string; target?: string; accountId?: string; label?: string; canExecute: boolean }) {
  return <Compose key={org} organization={org} initialRecipe={target} canExecute={canExecute} />;
}
