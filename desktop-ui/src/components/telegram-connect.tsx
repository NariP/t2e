import { ConnectorAccount } from "./connector-account";
export function TelegramConnect({ org, onConnected }: { org: string; onConnected?: () => void }) {
  return <ConnectorAccount key={org} org={org} service="telegram" onConnected={onConnected} />;
}
