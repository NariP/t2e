import { Button } from "@/components/ui/button";
import type { ChromeProfile } from "./model";

export function ProfileRow({
  profile,
  same,
  action,
  busy,
  onAction,
}: {
  profile: ChromeProfile;
  same: ChromeProfile[];
  action: string;
  busy: boolean;
  onAction: () => void;
}) {
  const twin = same.some((other) => other.id !== profile.id && other.name === profile.name);
  const detail = profile.account || (twin ? profile.id : "");
  return (
    <li className="flex items-center justify-between gap-3 rounded-md bg-secondary px-3 py-2">
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">{profile.name}</span>
        {detail && <span className="block truncate text-muted-foreground text-xs">{detail}</span>}
      </span>
      <Button size="sm" variant="outline" disabled={busy} onClick={onAction}>
        {action}
      </Button>
    </li>
  );
}
