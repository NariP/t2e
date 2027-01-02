import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { textFor } from "@/lib/translation";
import { useState } from "react";
import { revealChromeExtension } from "./bridge";

export function ChromeExtensionInstall({
  language,
  packagePath,
  disabled,
  onError,
}: {
  language: "en" | "ko";
  packagePath: string;
  disabled: boolean;
  onError: (cause: unknown) => void;
}) {
  const t = textFor(language);
  const [copied, setCopied] = useState(false);
  const openFinder = async () => {
    try {
      await revealChromeExtension();
    } catch (cause) {
      onError(cause);
    }
  };
  return (
    <div className="flex flex-col gap-2 text-[13px]" data-install-guide>
      <span className="leading-relaxed text-muted-foreground">
        {t(
          "If the path is a .zip file, copy it out of the app and unzip it first. Then turn on Developer mode on Chrome's extensions page and choose Load unpacked.",
          "경로가 .zip 파일이면 앱 밖으로 복사한 뒤 압축을 푸세요. 그다음 Chrome 확장 관리 화면에서 개발자 모드를 켜고 압축해제된 확장 프로그램을 로드하세요.",
        )}
      </span>
      <code className="truncate rounded bg-secondary px-2 py-1 text-[11px]">{packagePath}</code>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void openFinder()}
        >
          {t("Open in Finder", "Finder에서 열기")}
        </Button>
        <CopyButton
          text={packagePath}
          variant="outline"
          size="sm"
          onCopied={() => setCopied(true)}
          onFailure={onError}
        >
          {copied ? t("Copied", "복사됨") : t("Copy path", "경로 복사")}
        </CopyButton>
      </div>
    </div>
  );
}
