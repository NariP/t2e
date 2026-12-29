import { useText } from "@/features/organizations/language";
import { type SessionGit, mergeTarget, prLabel } from "@/lib/session-git";
import { FolderGit2, GitBranch, GitMerge, GitPullRequest, Pencil } from "lucide-react";
import { ChatLink } from "./chat-link";
import "./session-git-line.css";
export function SessionGitLine({
  git,
  link = true,
}: { git: SessionGit | null | undefined; link?: boolean }) {
  const t = useText();
  if (!git) return null;
  const target = mergeTarget(git);
  const pr = prLabel(git, t);
  return (
    <span className="session-git-line" aria-label={t("Git status", "git 상태")}>
      <span className="sg-item" title={t("Repository", "레포")}>
        <FolderGit2 size={12} />
        {git.repo}
      </span>
      <span className="sg-item" title={t("Branch", "브랜치")}>
        <GitBranch size={12} />
        {git.branch}
        {target && (
          <span className="sg-target" title={t("Merge target", "머지 대상")}>
            <GitMerge size={12} />
            {target}
          </span>
        )}
      </span>
      {git.inProgress && (
        <span
          className="sg-item sg-warn"
          title={t("Git operation in progress", "진행 중인 git 작업")}
        >
          {git.inProgress}
          {git.conflicts?.length ? ` · conflict ${git.conflicts.length}` : ""}
        </span>
      )}
      {!!git.behind && (
        <span
          className="sg-item sg-warn"
          title={t("Commits behind {base}", "{base}보다 뒤처진 commit", { base: String(git.base) })}
        >
          {git.behind} {"behind" as const}
        </span>
      )}
      {!!git.ahead && (
        <span
          className="sg-item"
          title={t("Commits ahead of {base}", "{base}보다 앞선 commit", { base: String(git.base) })}
        >
          {git.ahead} {"ahead" as const}
        </span>
      )}
      {git.behind === 0 && !!git.base && !git.inProgress && (
        <span
          className="sg-item sg-ok"
          title={t("Compared with {base}", "{base} 기준", { base: git.base })}
        >
          {"up to date" as const}
        </span>
      )}
      {git.worktree && (
        <span
          className="sg-item sg-worktree"
          title={t("Working in a worktree", "워크트리에서 작업 중")}
        >
          🌿 {git.worktree}
        </span>
      )}
      {git.changed > 0 && (
        <span className="sg-item" title={t("Uncommitted changed files", "커밋 안 한 변경 파일")}>
          <Pencil size={12} />
          {t("{count} changed", "변경 {count}", { count: git.changed })}
        </span>
      )}
      {pr &&
        (link && git.pr ? (
          <ChatLink href={git.pr.url}>
            <span className="sg-item sg-pr">
              <GitPullRequest size={12} />
              {pr}
            </span>
          </ChatLink>
        ) : (
          <span className="sg-item sg-pr">
            <GitPullRequest size={12} />
            {pr}
          </span>
        ))}
    </span>
  );
}
