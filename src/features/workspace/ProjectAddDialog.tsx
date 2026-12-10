import { useEffect, useRef } from "react";
import { Icon } from "../../components/shell/SidebarIcon";
import { Button } from "../../components/ui/button";
import { Select } from "../../components/ui/select";
import type { Organization } from "../organizations/policy";
export function ProjectAddDialog({
  ko,
  orgs,
  owner,
  onOwner,
  busy,
  error,
  onPick,
  onClose,
}: {
  ko: boolean;
  orgs: Organization[];
  owner: string;
  onOwner: (id: string) => void;
  busy: boolean;
  error: string;
  onPick: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (el.showModal) el.showModal();
    else el.open = true;
    return () => el.close?.();
  }, []);
  return (
    <dialog
      className="workspace-dialog"
      aria-labelledby="add-project-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <Button
        size="icon"
        variant="ghost"
        className="dialog-close"
        aria-label={ko ? "닫기" : "Close"}
        onClick={onClose}
        disabled={busy}
      >
        <Icon name="X" size={16} />
      </Button>
      <h2 id="add-project-title">{ko ? "프로젝트 추가" : "Add project"}</h2>
      <p>{ko ? "프로젝트에 붙일 태그를 선택하세요." : "Choose a tag for this project."}</p>
      <label className="local-tag-select" htmlFor="project-org-tag">
        <span>{ko ? "조직 태그" : "Organization tag"}</span>
        <Select
          className="select-trigger"
          id="project-org-tag"
          value={owner}
          onChange={(e) => onOwner(e.target.value)}
        >
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </label>
      {error && <p role="alert">{error}</p>}
      <Button disabled={busy || !orgs.some((o) => o.id === owner)} onClick={onPick}>
        {ko ? "폴더 선택" : "Choose folder"}
      </Button>
    </dialog>
  );
}
