export type ToolSafetyClass = 'read_only' | 'write' | 'external_send' | 'approval_required' | 'wait';

export interface BatchStep { id: string; tool: string; args: unknown }
export interface BatchLimits { maxSteps: number; maxOutputBytes: number }
export interface StepOutcome { stepId: string; tool: string; output: unknown; bytes: number; error: string | null }
export interface BatchReceipt {
  status: 'executed';
  completed: StepOutcome[];
  failedStepId: string | null;
  skippedStepIds: string[];
  totalBytes: number;
}
export interface BatchBlocked {
  status: 'needs_approval';
  blockedStepId: string;
  toolName: string;
  safetyClass: ToolSafetyClass;
  reason: string;
}
export type BatchDecision = BatchReceipt | BatchBlocked;

export const DEFAULT_BATCH_LIMITS: BatchLimits = {maxSteps: 12, maxOutputBytes: 32_768};

const toolsByClass: Partial<Record<ToolSafetyClass, string[]>> = {
  read_only: [
    'memory_list', 'memory_get', 'memory_search', 'today_overview', 'file_read', 'list_files', 'search_files',
    'git_status', 'git_diff', 'git_log', 'bots', 'routines_list', 'inbox_list', 'calendar_today', 'open_threads',
  ],
  wait: ['wait_for', 'short_wait', 'park_conversation'],
  external_send: ['inbox_reply', 'email_send', 'telegram_send', 'git_push', 'deploy_promote'],
  write: ['file_write', 'file_edit', 'file_delete', 'memory_save', 'bot_remember', 'terminal_run', 'git_commit'],
};
const safety = new Map(Object.entries(toolsByClass).flatMap(([kind, names]) => names.map(name => [name, kind as ToolSafetyClass] as const)));

export function classifyToolSafety(toolName: string): ToolSafetyClass {
  return safety.get(toolName) ?? 'approval_required';
}

function resolveReference(raw: string, outputs: Map<string, unknown>): unknown {
  if (!raw.startsWith('$prev.')) return raw;
  const [stepId, ...fields] = raw.slice('$prev.'.length).split('.');
  if (!stepId) throw new Error(`Invalid $prev reference: ${raw}`);
  if (!outputs.has(stepId)) throw new Error(`Referenced prior step output '${stepId}' not found.`);
  let value = outputs.get(stepId);
  for (const field of fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, field))
      throw new Error(`Field '${field}' not found in output of step '${stepId}'.`);
    value = (value as Record<string, unknown>)[field];
  }
  return structuredClone(value);
}

function resolveArgs(value: unknown, outputs: Map<string, unknown>): unknown {
  if (typeof value === 'string') return resolveReference(value, outputs);
  if (Array.isArray(value)) return value.map(item => resolveArgs(item, outputs));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveArgs(item, outputs)]));
}

export async function runReadOnlyBatch(
  steps: readonly BatchStep[],
  limits: Partial<BatchLimits> | undefined,
  classifier: (toolName: string) => ToolSafetyClass,
  dispatcher: (toolName: string, args: unknown) => unknown,
): Promise<BatchDecision> {
  const {maxSteps, maxOutputBytes} = {...DEFAULT_BATCH_LIMITS, ...limits};
  if (!(steps.length <= maxSteps)) throw new Error(`Batch exceeds max_steps limit (${steps.length} > ${maxSteps}).`);
  const plan = structuredClone(steps.map(({id, tool, args}) => ({id, tool, args})));

  const seen = new Set<string>();
  for (const step of plan) {
    const id = step.id.trim();
    if (!id) throw new Error('Batch step id must not be empty.');
    if (seen.has(id)) throw new Error(`Duplicate batch step id: ${id}`);
    seen.add(id);
  }
  for (const {id, tool} of plan) {
    const safetyClass = classifier(tool) ?? 'approval_required';
    if (safetyClass !== 'read_only')
      return {
        status: 'needs_approval', blockedStepId: id, toolName: tool, safetyClass,
        reason: `Tool '${tool}' requires explicit approval outside read-only batch execution.`,
      };
  }

  const outputs = new Map<string, unknown>();
  const receipt: BatchReceipt = {status: 'executed', completed: [], failedStepId: null, skippedStepIds: [], totalBytes: 0};
  for (const [index, {id, tool, args}] of plan.entries()) {
    const resolved = resolveArgs(args, outputs);
    let text: string;
    try {
      text = JSON.stringify(await dispatcher(tool, resolved)) ?? 'null';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      receipt.completed.push({stepId: id, tool, output: null, bytes: 0, error: message});
      receipt.failedStepId = id;
      receipt.skippedStepIds = plan.slice(index + 1).map(step => step.id);
      break;
    }
    const bytes = Buffer.byteLength(text);
    receipt.totalBytes += bytes;
    if (!(receipt.totalBytes <= maxOutputBytes))
      throw new Error(`Batch output exceeds max_output_bytes budget (${receipt.totalBytes} > ${maxOutputBytes}).`);
    const output: unknown = JSON.parse(text);
    outputs.set(id, output);
    receipt.completed.push({stepId: id, tool, output, bytes, error: null});
  }
  return receipt;
}
