import { useText } from "@/features/organizations/language";
import type { FileList as Listing } from "@/lib/code-view";
import { useMemo } from "react";
import { Input } from "../ui/input";
import { MenuButton } from "../ui/rows";
import { TruncatedList } from "./file-notes";

const SHOWN = 400;

export function PathText({ path, className = "" }: { path: string; className?: string }) {
  return (
    <span className={`block min-w-0 flex-1 truncate text-left [direction:rtl] ${className}`}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  );
}

export function FileList({
  listing,
  failed,
  path,
  query,
  onQuery,
  pick,
}: {
  listing: Listing | null;
  failed: boolean;
  path: string;
  query: string;
  onQuery: (query: string) => void;
  pick: (path: string) => void;
}) {
  const t = useText();
  const files = listing?.files ?? null;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files || []).filter((f) => !q || f.toLowerCase().includes(q)).slice(0, SHOWN);
  }, [files, query]);
  return (
    <>
      <Input
        size="sm"
        aria-label={t("Find files", "파일 찾기")}
        placeholder={t("Find files", "파일 찾기")}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
      />
      {!files && !failed && <output>{t("Loading…", "불러오는 중…")}</output>}
      {files && (
        <ul className="code-view-list">
          {shown.map((f) => (
            <li key={f}>
              <MenuButton
                type="button"
                aria-current={f === path || undefined}
                title={f}
                onClick={() => pick(f)}
              >
                <PathText path={f} className="code-view-name" />
              </MenuButton>
            </li>
          ))}
        </ul>
      )}
      {listing?.truncated && <TruncatedList shown={files?.length ?? 0} />}
      {files && files.length > shown.length && !query && (
        <p className="code-view-meta">
          {t(
            "{shown} of {total}. Search by name.",
            "{total}개 중 {shown}개. 이름으로 찾아 주세요.",
            {
              shown: shown.length,
              total: files.length,
            },
          )}
        </p>
      )}
    </>
  );
}
