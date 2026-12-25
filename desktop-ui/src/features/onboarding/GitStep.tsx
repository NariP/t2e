import {
  type GitDraft,
  GitProfileSettings,
  type GitStatus,
} from "../organizations/GitProfileSettings";

export function GitStep({
  ko,
  organization,
  draft,
  onDraftChange,
  onStatus,
}: {
  ko: boolean;
  organization: string;
  draft: GitDraft;
  onDraftChange: (draft: GitDraft) => void;
  onStatus: (status: GitStatus) => void;
}) {
  return (
    <div className="guide-git">
      <GitProfileSettings
        ko={ko}
        initialOrg={organization}
        draft={draft}
        onDraftChange={onDraftChange}
        onStatus={onStatus}
      />
      <p>
        {ko
          ? "저장소별 설정은 설정 → 조직 → Git 프로필에서 변경할 수 있어요."
          : "Manage repository overrides in Settings → Organizations → Git profiles."}
      </p>
    </div>
  );
}
