import { errorMessage } from "@/lib/error-text";
import { p2 } from "@/lib/p2-commands";
import { useEffect, useState } from "react";

export function CapabilityWarnings({ providerId }: { providerId: string }) {
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void p2
      .customProviderCheckCapabilities(providerId, { tools: true, vision: true, codeMode: true })
      .then(
        (result) => {
          if (live) setWarnings(result ?? []);
        },
        (cause) => {
          if (live)
            setWarnings([
              errorMessage(cause, {
                en: "Could not check supported features.",
                ko: "지원 기능을 확인하지 못했어요.",
              }),
            ]);
        },
      );
    return () => {
      live = false;
    };
  }, [providerId]);
  return (
    <>
      {warnings.map((warning) => (
        <output className="custom-provider-desc" key={warning}>
          {warning}
        </output>
      ))}
    </>
  );
}
