import { loopbackIds, loopbackService, loopbackServices } from "#notification-declarations";
import { ConnectorAccount } from "./connector-account";
export function GoogleConnect({
  org,
  service,
  onConnected,
}: {
  org: string;
  service?: string;
  onConnected?: () => void;
}) {
  const spec = service ? loopbackService(service) : loopbackServices[0];
  const id = loopbackIds.find((key) => key === spec?.id);
  if (!id) return null;
  return <ConnectorAccount key={org + service} org={org} service={id} onConnected={onConnected} />;
}
