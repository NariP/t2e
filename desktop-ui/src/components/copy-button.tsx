import { useAction } from "@/lib/use-action";
import type { ComponentProps } from "react";
import { Button } from "./ui/button";

type CopyProps = Pick<
  ComponentProps<typeof Button>,
  "className" | "aria-label" | "title" | "size" | "variant" | "children"
> & {
  text: string;
  onCopied?: () => void;
  onFailure: (cause: unknown) => void;
  stopPropagation?: boolean;
};
export function CopyButton({ text, onCopied, onFailure, stopPropagation, ...props }: CopyProps) {
  const { run } = useAction(undefined);
  return (
    <Button
      {...props}
      type="button"
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation();
        void run(
          async () => {
            await navigator.clipboard.writeText(text);
            return true;
          },
          (cause) => {
            onFailure(cause);
            return undefined;
          },
        ).then((done) => {
          if (done) onCopied?.();
        });
      }}
    />
  );
}
