import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage } from "@/lib/error-text";
import { nativeWorkspace } from "@/lib/workspace";
import { FolderOpen, Pencil, Plus } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { GitProfileSettings } from "../features/organizations/GitProfileSettings";
import {
  type Organization,
  addOrganization,
  changeOrganization,
  organizationColors,
} from "../features/organizations/policy";
import { updateDirectory, useDirectory } from "../features/organizations/store";
import { attempt } from "../lib/attempt";
import { LinkProfiles } from "./link-profiles";
import { localFolders, useDefaultProjectFolder } from "./project-folders";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export const organizationSaveError = (cause: unknown) =>
  cause instanceof Error && cause.message === "That organization name is already in use."
    ? "이미 사용 중인 조직 이름이에요."
    : errorMessage(cause, "조직을 저장하지 못했어요.");

export async function createOrganization(name: string) {
  const id = crypto.randomUUID();
  await updateDirectory((directory) => addOrganization(directory, id, name));
  return id;
}

function Editor({ row, close }: { row: Organization | null; close: () => void }) {
  const [name, setName] = useState(row?.name ?? "");
  const [color, setColor] = useState(row?.color ?? organizationColors[0]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || saving.current) return;
    saving.current = true;
    setBusy(true);
    await attempt(
      async () => {
        if (row)
          await updateDirectory((directory) => changeOrganization(directory, row.id, name, color));
        else await createOrganization(name);
        close();
      },
      (cause) => setError(organizationSaveError(cause)),
      () => {
        saving.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving.current) close();
      }}
    >
      <DialogContent aria-describedby={undefined} closeLabel="닫기">
        <DialogTitle>{row ? "조직 편집" : "새 조직"}</DialogTitle>
        <form className="space-y-4" onSubmit={submit}>
          <label className="grid gap-1">
            조직 이름
            <Input
              value={name}
              maxLength={120}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {row && (
            <label className="grid gap-1">
              색상
              <Input
                type="color"
                bare
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </label>
          )}
          <ErrorLine>{error}</ErrorLine>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              취소
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {row ? "변경 저장" : "조직 만들기"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OrganizationRow({
  row,
  onEdit,
}: {
  row: Organization;
  onEdit: () => void;
}) {
  const { path, shortPath, busy, error, change } = useDefaultProjectFolder(row.id);
  return (
    <div className="settings-row">
      <span className="settings-label">
        <span className="inline-flex items-center gap-2 font-medium">
          <span
            className="size-2 shrink-0 rounded-full bg-muted-foreground"
            style={row.color ? { backgroundColor: row.color } : undefined}
            aria-hidden="true"
          />
          {row.name}
        </span>
        {localFolders && (
          <small title={path || undefined}>
            {shortPath ? `기본 폴더: ${shortPath}` : "기본 폴더: 불러오는 중…"}
          </small>
        )}
        <ErrorLine>{error}</ErrorLine>
      </span>
      <div className="flex items-center gap-1">
        {localFolders && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={`${row.name} 기본 폴더 변경`}
            title="기본 폴더 변경"
            onClick={change}
          >
            <FolderOpen />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`${row.name} 편집`}
          title={`${row.name} 편집`}
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      </div>
    </div>
  );
}

export function OrganizationManager() {
  const { directory, error } = useDirectory();
  const [editing, setEditing] = useState<Organization | null | undefined>(undefined);
  if (!directory) return <output>{error ?? "조직을 불러오는 중…"}</output>;
  return (
    <>
      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>조직 및 기본 프로젝트 폴더</h3>
            <p className="settings-hint">
              조직별로 색상과 새 프로젝트가 저장될 기본 폴더를 정합니다.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setEditing(null)}>
            <Plus size={14} />새 조직
          </Button>
        </div>
        <div className="settings-card">
          {directory.organizations.map((row) => (
            <OrganizationRow key={row.id} row={row} onEdit={() => setEditing(row)} />
          ))}
        </div>
      </section>
      <GitProfileSettings />
      {nativeWorkspace && <LinkProfiles />}
      {editing !== undefined && <Editor row={editing} close={() => setEditing(undefined)} />}
    </>
  );
}
