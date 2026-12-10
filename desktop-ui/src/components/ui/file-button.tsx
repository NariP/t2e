import { Upload } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "./button";
type Pick = {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  label: string;
  onFiles: (files: File[]) => void;
};
export function FileInput({
  accept,
  multiple,
  disabled,
  label,
  onFiles,
  ref,
}: Pick & { ref?: Ref<HTMLInputElement> }) {
  return (
    <input
      ref={ref}
      type="file"
      hidden
      accept={accept}
      multiple={multiple}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => {
        onFiles(Array.from(e.target.files || []));
        e.target.value = "";
      }}
    />
  );
}
export function FileButton({
  children,
  size = "sm",
  ...pick
}: Pick & { children?: ReactNode; size?: "sm" | "default" }) {
  return (
    <Button asChild variant="outline" size={size}>
      <label data-disabled={pick.disabled || undefined}>
        <Upload size={16} />
        {children || pick.label}
        <FileInput {...pick} />
      </label>
    </Button>
  );
}
