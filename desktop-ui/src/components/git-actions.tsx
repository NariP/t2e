import { useText } from "@/features/organizations/language";
import { showInCodeView } from "@/lib/code-view";
import { displayLanguage } from "@/lib/error-text";
import type { SessionGit } from "@/lib/session-git";
import { Code2 } from "lucide-react";
import { GitCards } from "../features/organizations/GitCards";
import { Button } from "./ui/button";
import { useWorkbench } from "./workbench";
export function GitActions({
  sessionId,
  running,
}: { git: SessionGit; sessionId: string; running: boolean }) {
  const t = useText();
  const { open } = useWorkbench();
  return (
    <div className="git-actions">
      {running ? (
        <small>
          {t(
            "Git actions are available once the task finishes.",
            "작업이 끝나면 Git 작업을 실행할 수 있어요.",
          )}
        </small>
      ) : (
        <GitCards thread={sessionId} language={displayLanguage()} />
      )}
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          showInCodeView({ sessionId, tab: "changes" });
          open("changes");
        }}
      >
        <Code2 />
        {t("Code", "코드")}
      </Button>
    </div>
  );
}
