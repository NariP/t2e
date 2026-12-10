import { ConnectorAccount } from "./connector-account";
export function GoogleConnect({
  org,
  service = "gmail",
  onConnected,
}: {
  org: string;
  service?: "gmail" | "google-calendar";
  onConnected?: () => void;
}) {
  return (
    <ConnectorAccount
      key={org + service}
      org={org}
      service={service === "gmail" ? "googleGmail" : "googleCalendar"}
      onConnected={onConnected}
    />
  );
}
