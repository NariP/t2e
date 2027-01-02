import { useText } from "@/features/organizations/language";
import { EnvImport as CredentialImport } from "../features/organizations/EnvImport";
import { nativeWorkspace, remoteWorkspace } from "../lib/workspace";
export function PasswordImport({ org }: { org: string }) {
  const t = useText();
  if (!nativeWorkspace || remoteWorkspace || !org || org === "all")
    return (
      <p>
        {t(
          "Choose the organization to import into in the Mac app.",
          "Mac 앱에서 가져올 조직을 선택해 주세요.",
        )}
      </p>
    );
  return <CredentialImport key={org} only="password" organization={org} />;
}
