import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { noticeService } from "@/lib/notice-services";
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

export function NoticeService({ service, label }: { service: string; label: string }) {
  const language = useDisplayLanguage();
  const brand = noticeService(service);
  if (!brand?.brandIcon)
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
          <Pressable type="button" className="notice-brand" aria-label={brand.names[language]}>
            <img src={`/brand/services/${brand.brandIcon}`} alt="" width={24} height={24} />
          </Pressable>
        </TooltipTrigger>
        <TooltipContent className="notice-brand-tooltip" side="top" sideOffset={6}>
          {brand.names[language]}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
