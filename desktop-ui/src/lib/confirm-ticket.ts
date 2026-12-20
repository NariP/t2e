import { z } from "zod";
import type { StatusTone } from "../components/ui/status-badge";

import type { TicketOutcome, TicketReview, TicketState } from "./ipc.generated";

export type ConfirmState = TicketState;
export type ConfirmTicket = TicketReview;
export type ConfirmOutcome = TicketOutcome;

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
  const { message: previousMessage, error: previousError, ...fields } = review;
  return { ...fields, ...outcome };
}
