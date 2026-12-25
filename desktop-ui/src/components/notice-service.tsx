import { useText } from "@/features/organizations/language";
import { organizationName, useOrganizations } from "@/lib/orgs";
import { Bell } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./notice-service.css";
import { Badge } from "./ui/badge";
import { Pressable } from "./ui/rows";
export function NoticeAccount({ org }: { org: string }) {
  const t = useText();
  const orgs = useOrganizations();
  const label = organizationName(org, t, orgs);
  return (
    <Badge variant="secondary" className="notice-account-badge">
      {label}
    </Badge>
  );
}

const brands: Record<string, { name: string; file: string }> = {
  slack: { name: "Slack", file: "slack.png" },
  notion: { name: "Notion", file: "notion.svg" },
  figma: { name: "Figma", file: "figma.svg" },
};
export function NoticeService({ service, label }: { service: string; label: string }) {
  const brand = brands[service];
  if (!brand)
    return (
      <span className="notice-service">
        <Bell size={14} />
        {label}
      </span>
    );
  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Pressable type="button" className="notice-brand" aria-label={brand.name}>
            <img src={`/brand/services/${brand.file}`} alt="" width={24} height={24} />
          </Pressable>
        </TooltipTrigger>
        <TooltipContent className="notice-brand-tooltip" side="top" sideOffset={6}>
          {brand.name}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
