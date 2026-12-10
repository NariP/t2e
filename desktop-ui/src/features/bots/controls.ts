import { invoke } from "@tauri-apps/api/core";
import type { RunnerId } from "../onboarding/model";
export type Definition = {
  name: string;
  duty: string;
  skills: string[];
  projects: string[];
  runner: RunnerId | null;
};
export type Details = {
  id: string;
  definition: Definition;
  memory: string;
  ask: string[];
  motion: boolean;
  autonomous: boolean;
  next: {
    id: string;
    text: string;
    phase: string;
    risk: string;
    design: boolean;
    recommendation: string;
  }[];
};
export type Proposal = {
  dismissed?: boolean;
  id: number;
  bot: string | null;
  reason?: string;
  definition: Definition;
};
export function botAction<T>(org: string, operation: Record<string, unknown>) {
  return invoke<T>("today_control", { organization: org, action: { kind: "bot", operation } });
}
