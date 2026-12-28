import { ConnectorAccount, phoneService } from "./connector-account";
export function TelegramConnect({ org, onConnected }: { org: string; onConnected?: () => void }) {
  if (!phoneService) return null;
  return <ConnectorAccount key={org} org={org} service={phoneService} onConnected={onConnected} />;
}
