import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { useHide, visibleOrgs } from "@/lib/hide-mode";
import { ALL, type OrganizationTag, tagLabel, useOrganizations } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { useState } from "react";
import { createOrganization, organizationSaveError } from "./organization-manager";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import "./organization-tag-select.css";
const NEW = "__new_organization__";
function NewOrganization({
  onCreated,
  onCancel,
}: {
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const t = useText();
  const [name, setName] = useState("");
  const { busy, error, run: execute } = useAction("");
  async function create() {
    if (!name.trim()) return;
    await execute(async () => onCreated(await createOrganization(name)), organizationSaveError);
  }
  return (
    <div className="local-tag-new">
      <Input
        aria-label={t("New organization name", "새 조직 이름")}
        placeholder={t("Organization name", "조직 이름")}
        value={name}
        maxLength={120}
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void create();
        }}
      />
      <Button type="button" disabled={busy || !name.trim()} onClick={() => void create()}>
        {t("Create organization", "조직 만들기")}
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
        {t("Cancel", "취소")}
      </Button>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
export function OrganizationTagSelect({
  value,
  onChange,
  allowAll = false,
  allowCreate = false,
  label,
  onOpenChange,
}: {
  value: string;
  onChange: (tag: OrganizationTag | typeof ALL) => void;
  allowAll?: boolean;
  allowCreate?: boolean;
  label?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = useText();
  const shownLabel = label ?? t("Organization tag", "조직 태그");
  const hide = useHide();
  const tags = useOrganizations().map((row) => row.id);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="local-tag-select">
        <span>{shownLabel}</span>
        <Select
          label={shownLabel}
          value={value}
          onValueChange={(tag) => {
            if (tag === NEW) setCreating(true);
            else onChange(tag as OrganizationTag | typeof ALL);
          }}
          onOpenChange={onOpenChange}
          options={[
            ...(allowAll ? [{ value: ALL, label: t("All", "전체") }] : []),
            ...visibleOrgs(hide, tags).map((tag) => ({ value: tag, label: tagLabel(tag) })),
            ...(allowCreate ? [{ value: NEW, label: t("New organization", "새 조직") }] : []),
          ]}
        />
      </div>
      {allowCreate && creating && (
        <NewOrganization
          onCancel={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onChange(id);
          }}
        />
      )}
    </>
  );
}
