import { useText } from "@/features/organizations/language";
import { remoteWorkspace } from "@/lib/workspace";
import { Compose } from "../features/deployments/Compose";
export function ServerDeployment({
  org,
  target,
  canExecute,
}: { org: string; target?: string; accountId?: string; label?: string; canExecute: boolean }) {
  const t = useText();
  if (remoteWorkspace)
    return (
      <p className="deployment-note">
        {t("Deploy Compose servers on your Mac.", "Compose 서버 배포는 Mac에서 진행해 주세요.")}
      </p>
    );
  return <Compose key={org} organization={org} initialRecipe={target} canExecute={canExecute} />;
}
