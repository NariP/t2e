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
    <details>
      <summary>{t("Install the extension", "확장 설치")}</summary>
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {t(
          "Extract the package if zipped, enable Developer mode in Chrome Extensions, then choose Load unpacked.",
          "압축 파일이면 먼저 풀고, Chrome 확장 관리 화면에서 개발자 모드를 켜고 압축해제된 확장 프로그램을 로드하세요.",
        )}
      </p>
      <code>{packagePath}</code>
      <div className="mt-2 flex flex-wrap items-center gap-2">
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
    </details>
  );
}
