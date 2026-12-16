import { Suspense, lazy } from "react";

const QRCodeSVG = lazy(async () => ({ default: (await import("qrcode.react")).QRCodeSVG }));

export function RemoteQrCode(props: { value: string; size: number; title: string }) {
  return (
    <Suspense fallback={<output>{props.title} 준비 중…</output>}>
      <QRCodeSVG {...props} marginSize={4} />
    </Suspense>
  );
}
