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
    <span className="session-git-line" aria-label="git 상태">
      <span className="sg-item" title="레포">
        <FolderGit2 size={12} />
        {git.repo}
      </span>
      <span className="sg-item" title="브랜치">
        <GitBranch size={12} />
        {git.branch}
        {target && (
          <span className="sg-target" title="머지 대상">
            <GitMerge size={12} />
            {target}
          </span>
        )}
      </span>
      {git.inProgress && (
        <span className="sg-item sg-warn" title="진행 중인 git 작업">
          {git.inProgress}
          {git.conflicts?.length ? ` · conflict ${git.conflicts.length}` : ""}
        </span>
      )}
      {!!git.behind && (
        <span className="sg-item sg-warn" title={`${git.base}보다 뒤처진 commit`}>
          {git.behind} behind
        </span>
      )}
      {!!git.ahead && (
        <span className="sg-item" title={`${git.base}보다 앞선 commit`}>
          {git.ahead} ahead
        </span>
      )}
      {git.behind === 0 && !!git.base && !git.inProgress && (
        <span className="sg-item sg-ok" title={`${git.base} 기준`}>
          up to date
        </span>
      )}
      {git.worktree && (
        <span className="sg-item sg-worktree" title="워크트리에서 작업 중">
          🌿 {git.worktree}
        </span>
      )}
      {git.changed > 0 && (
        <span className="sg-item" title="커밋 안 한 변경 파일">
          <Pencil size={12} />
          변경 {git.changed}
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
