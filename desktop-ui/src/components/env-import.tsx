import { EnvImport as CredentialImport } from "../features/organizations/EnvImport";
import { nativeWorkspace, remoteWorkspace } from "../lib/workspace";
export function EnvImport({ org }: { org: string }) {
  if (!nativeWorkspace || remoteWorkspace || !org || org === "all")
    return <p>Mac 앱에서 가져올 조직을 선택해 주세요.</p>;
  return <CredentialImport key={org} only="api-key" organization={org} />;
}
