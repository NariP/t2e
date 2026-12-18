import { z } from "zod";
import type { StatusTone } from "../components/ui/status-badge";

export type ConfirmState = "pending" | "running" | "done" | "failed" | "cancelled" | "expired";
export type ConfirmRow = { label: string; value: string };
export type ConfirmTicket = {
  ticket: string;
  kind: string;
  generationKey?: import("../features/organizations/connector-policy").BindingContext;
  title: string;
  summary?: string;
  rows: ConfirmRow[];
  warnings?: string[];
  confirmLabel: string;
  danger: boolean;
  expires: number;
  state: ConfirmState;
  message?: string;
  error?: string;
};
export type ConfirmOutcome = {
  state: ConfirmState;
  message?: string;
  error?: string;
};

export const confirmTicketSchema = z.strictObject({ ticket: z.string().min(1).max(100) });
export function confirmTicketId(source: string): string | null {
  if (source.length > 1000) return null;
  try {
    return confirmTicketSchema.parse(JSON.parse(source)).ticket;
  } catch {
    return null;
  }
}

export const CONFIRM_STATES: Record<ConfirmState, { tone: StatusTone; label: string }> = {
  pending: { tone: "warning", label: "확인 대기" },
  running: { tone: "info", label: "실행 중" },
  done: { tone: "success", label: "완료" },
  failed: { tone: "error", label: "실패" },
  cancelled: { tone: "neutral", label: "취소됨" },
  expired: { tone: "neutral", label: "만료됨" },
};

export function applyTicketOutcome(review: ConfirmTicket, outcome: ConfirmOutcome): ConfirmTicket {
  return {
    ...review,
    state: outcome.state,
    message: outcome.message,
    error: outcome.error,
  };
}
