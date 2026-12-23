import {referenceNotes} from './context.ts';
import type {Ask, BridgeEvent, Finish, RunConfig} from './types.ts';

export interface ToolResult { error?: string; value?: any; [key: string]: unknown }
export interface Inbound { type: string; id?: string; [key: string]: any }
export type EngineMessage = any;

export interface RunHost {
  readonly config: RunConfig;
  readonly stopped: boolean;
  readonly finished: boolean;
  stopAgent: () => void;
  cleanup: () => void;
  acceptInput: ((message: Inbound) => Promise<void> | void) | undefined;
  emit(event: BridgeEvent): void;
  finish: Finish;
  appTool(args: {action: string; input: string}): Promise<ToolResult>;
  ask: Ask;
  steerAck(id: string | undefined, status: string): void;
  fullContext(): string;
  cleanEnv(): NodeJS.ProcessEnv;
  runAbort: AbortController;
}

export interface RunnerAdapter {
  start(host: RunHost): Promise<void>;
  steer(host: RunHost, message: Inbound): Promise<void> | void;
}

export function steerActiveRun(host: RunHost, message: Inbound): Promise<void> | void {
  if (!host.acceptInput) return host.steerAck(message.id, 'defer');
  if (!message.notes) return host.acceptInput(message);
  const {notes, ...input} = message;
  return host.acceptInput({...input, type: message.type, prompt: (message.prompt ?? '') + referenceNotes(notes)});
}
