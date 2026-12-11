import { OPERATIONS, type Operation } from "@/lib/connector-actions";
import { StatusBadge } from "./ui/status-badge";

export function OperationBadge({ operation }: { operation: Operation }) {
  const { label, tone } = OPERATIONS[operation];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
