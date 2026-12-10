import { type OrganizationTag, PERSONAL, tagLabel } from "@/lib/orgs";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { pickFolder } from "../features/workspace/api";
import { OrganizationTagSelect } from "./organization-tag-select";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export function ConnectProjectDialog({
  open,
  onOpenChange,
  org,
  busy,
  error,
  attempt,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  org: string;
  busy: boolean;
  error: string;
  attempt: (fn: () => Promise<void>) => Promise<void>;
  onConnected: (projectId: string) => Promise<void> | void;
}) {
  const [path, setPath] = useState("");
  const [newProjectTag, setNewProjectTag] = useState<OrganizationTag>(PERSONAL);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>프로젝트 연결</DialogTitle>
          <DialogDescription>
            선택한 폴더에서 에이전트가 파일을 읽고 수정할 수 있습니다.
          </DialogDescription>
        </DialogHeader>
        <form
          className="workspace-form"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => {
              const p = await call<{ id: string }>("connect_project", {
                path,
                org: org === "all" ? newProjectTag : org,
              });
              setPath("");
              await onConnected(p.id);
            });
          }}
        >
          {org === "all" ? (
            <OrganizationTagSelect
              allowCreate
              value={newProjectTag}
              onChange={(tag) => {
                if (tag !== "all") setNewProjectTag(tag);
              }}
            />
          ) : (
            <p className="selected-org-note">{tagLabel(org)}</p>
          )}
          <label>
            프로젝트 폴더
            <Input
              value={path}
              placeholder="/Users/…/my-project"
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <Button
            variant="outline"
            type="button"
            onClick={() =>
              void attempt(async () => {
                const selected = await pickFolder();
                if (typeof selected === "string") setPath(selected);
              })
            }
          >
            폴더 선택
          </Button>
          {error && (
            <p role="alert" className="workspace-error">
              {error}
            </p>
          )}
          <Button disabled={!path.trim() || busy} type="submit">
            연결
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
