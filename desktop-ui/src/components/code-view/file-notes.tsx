import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { codeView } from "@/lib/code-view";
import { errorMessage } from "@/lib/error-text";
import { formatNumber } from "@/lib/format";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "../ui/button";

const canReveal = nativeWorkspace && !remoteWorkspace;

export function PlainFolderNote() {
  const t = useText();
  return (
    <p className="code-view-meta">
      {t(
        "Not a Git repository, so changed files aren't shown.",
        "Git 저장소가 아니라 바뀐 파일은 보여 주지 않아요.",
      )}
    </p>
  );
}

export function TruncatedList({ shown }: { shown: number }) {
  const t = useText();
  return (
    <p className="code-view-meta">
      {t(
        "Too many files, so only the first {count} are shown.",
        "파일이 많아 처음 {count}개만 보여요.",
        { count: formatNumber(shown) },
      )}
    </p>
  );
}

export function TruncatedText() {
  const t = useText();
  return (
    <p className="code-view-meta">
      {t(
        "The file is large, so only the first 256KB is shown.",
        "파일이 커서 앞부분 256KB만 보여 줘요.",
      )}
    </p>
  );
}

export function BinaryFile({
  where,
  path,
}: { where: { sessionId?: string; projectId?: string }; path: string }) {
  const t = useText();
  const [error, setError] = useState("");
  return (
    <div>
      <p>
        {t(
          "Binary file, so its content isn't shown.",
          "바이너리 파일이라 내용을 보여 주지 않아요.",
        )}
      </p>
      {canReveal && (
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            setError("");
            void codeView(where, "reveal", { path }).catch((e) =>
              setError(errorMessage(e, t("Couldn't open in Finder.", "Finder에서 열지 못했어요."))),
            );
          }}
        >
          {t("Show in Finder", "Finder에서 보기")}
        </Button>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
