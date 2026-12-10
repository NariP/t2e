import type {AskReply, BridgeEvent, Finish, RunConfig} from './types.ts';

export interface ToolResult { error?: string; value?: any; [key: string]: unknown }
export interface Inbound { type: string; id?: string; [key: string]: any }
export type EngineMessage = any;

export interface RunHost {
  readonly config: RunConfig;
  readonly stopped: boolean;
  readonly finished: boolean;
  stopAgent: () => void;
  cleanup: () => void;
  steer: ((message: Inbound) => Promise<void> | void) | undefined;
  emit(event: BridgeEvent): void;
  finish: Finish;
  appTool(args: {action: string; input: string}): Promise<ToolResult>;
  ask(kind: 'permission' | 'question' | 'captcha', title: string, details?: string, questions?: unknown[], id?: string, signal?: AbortSignal): Promise<AskReply>;
  steerAck(id: string | undefined, status: string): void;
  fullContext(): string;
  cleanEnv(): NodeJS.ProcessEnv;
  runAbort: AbortController;
}
