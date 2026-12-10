import { useHide, visibleOrgs } from "@/lib/hide-mode";
import { ALL, type OrganizationTag, tagLabel, useOrganizations } from "@/lib/orgs";
import { Select } from "./ui/select";
import "./organization-tag-select.css";
export function OrganizationTagSelect({
  value,
  onChange,
  allowAll = false,
  label = "조직 태그",
  onOpenChange,
}: {
  value: string;
  onChange: (tag: OrganizationTag | typeof ALL) => void;
  allowAll?: boolean;
  label?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const hide = useHide();
  const tags = useOrganizations().map((row) => row.id);
  return (
    <div className="local-tag-select">
      <span>{label}</span>
      <Select
        label={label}
        value={value}
        onValueChange={(tag) => onChange(tag as OrganizationTag | typeof ALL)}
        onOpenChange={onOpenChange}
        options={[
          ...(allowAll ? [{ value: ALL, label: "전체" }] : []),
          ...visibleOrgs(hide, tags).map((tag) => ({ value: tag, label: tagLabel(tag) })),
        ]}
      />
    </div>
  );
}
