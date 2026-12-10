import { attempt } from "@/lib/attempt";
import { useHide, visibleOrgs } from "@/lib/hide-mode";
import { ALL, type OrganizationTag, tagLabel, useOrganizations } from "@/lib/orgs";
import { useRef, useState } from "react";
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
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  async function create() {
    if (!name.trim() || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => onCreated(await createOrganization(name)),
      (cause) => setError(organizationSaveError(cause)),
      () => {
        saving.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <div className="local-tag-new">
      <Input
        aria-label="새 조직 이름"
        placeholder="조직 이름"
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
        조직 만들기
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
        취소
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function OrganizationTagSelect({
  value,
  onChange,
  allowAll = false,
  allowCreate = false,
  label = "조직 태그",
  onOpenChange,
}: {
  value: string;
  onChange: (tag: OrganizationTag | typeof ALL) => void;
  allowAll?: boolean;
  allowCreate?: boolean;
  label?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const hide = useHide();
  const tags = useOrganizations().map((row) => row.id);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="local-tag-select">
        <span>{label}</span>
        <Select
          label={label}
          value={value}
          onValueChange={(tag) => {
            if (tag === NEW) setCreating(true);
            else onChange(tag as OrganizationTag | typeof ALL);
          }}
          onOpenChange={onOpenChange}
          options={[
            ...(allowAll ? [{ value: ALL, label: "전체" }] : []),
            ...visibleOrgs(hide, tags).map((tag) => ({ value: tag, label: tagLabel(tag) })),
            ...(allowCreate ? [{ value: NEW, label: "새 조직" }] : []),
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
