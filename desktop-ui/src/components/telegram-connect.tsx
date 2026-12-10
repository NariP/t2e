import { ConnectorAccount } from "./connector-account";
export function TelegramConnect({ org }: { org: string }) {
  return <ConnectorAccount key={org} org={org} service="telegram" />;
}
