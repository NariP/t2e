import { useText } from "@/features/organizations/language";
import { Suspense, lazy } from "react";

const QRCodeSVG = lazy(async () => ({ default: (await import("qrcode.react")).QRCodeSVG }));

export function RemoteQrCode(props: { value: string; size: number; title: string }) {
  const t = useText();
  return (
    <Suspense
      fallback={
        <output>{t("Preparing {title}…", "{title} 준비 중…", { title: props.title })}</output>
      }
    >
      <QRCodeSVG {...props} marginSize={4} />
    </Suspense>
  );
}
