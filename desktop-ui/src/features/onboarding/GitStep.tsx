import { textFor } from "@/lib/translation";
import {
  type GitDraft,
  GitProfileSettings,
  type GitStatus,
} from "../organizations/GitProfileSettings";

export function GitStep({
  language,
  organization,
  draft,
  onDraftChange,
  onStatus,
}: {
  language: "en" | "ko";
  organization: string;
  draft: GitDraft;
  onDraftChange: (draft: GitDraft) => void;
  onStatus: (status: GitStatus) => void;
}) {
  const t = textFor(language);
  return (
    <div className="guide-git">
      <GitProfileSettings
        language={language}
        initialOrg={organization}
        draft={draft}
        onDraftChange={onDraftChange}
        onStatus={onStatus}
      />
      <p>
        {t(
          "Manage repository overrides in Settings → Organizations → Git profiles.",
          "저장소별 설정은 설정 → 조직 → Git 프로필에서 변경할 수 있어요.",
        )}
      </p>
    </div>
  );
}
