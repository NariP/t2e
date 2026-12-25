import { useText } from "@/features/organizations/language";
import type { ChangedFile } from "@/lib/code-view";
import { MenuButton } from "../ui/rows";

function ChangeSummary({ file: f }: { file: ChangedFile }) {
  if (f.status === "untracked") return "new";
  if (f.status === "deleted") return "deleted";
  return (
    <>
      {!!f.added && <span className="code-view-add">+{f.added}</span>}{" "}
      {!!f.deleted && <span className="code-view-del">−{f.deleted}</span>}
    </>
  );
}

export function ChangeList({
  changes,
  failed,
  path,
  pick,
}: {
  changes: { files: ChangedFile[] } | null;
  failed: boolean;
  path: string;
  pick: (path: string) => void;
}) {
  const t = useText();
  if (!changes) return failed ? null : <output>{t("Loading…", "불러오는 중…")}</output>;
  if (!changes.files.length) return <p>{t("No changed files.", "바뀐 파일이 없어요.")}</p>;
  return (
    <ul className="code-view-list">
      {changes.files.map((f) => (
        <li key={f.path}>
          <MenuButton
            type="button"
            aria-current={f.path === path || undefined}
            title={f.path}
            onClick={() => pick(f.path)}
          >
            <span className="code-view-name">{f.path.split("/").pop()}</span>
            <small>
              <ChangeSummary file={f} />
            </small>
          </MenuButton>
        </li>
      ))}
    </ul>
  );
}
