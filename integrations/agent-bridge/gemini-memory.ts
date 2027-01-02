import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {BridgeEvent} from './types.ts';

const KEPT_STEPS = 60;
const STEP_CHARS = 300;
const REPLY_CHARS = 1500;

const notice = (requestFile: string): string => `T2E instructions for this conversation.
They replace any earlier copy of T2E instructions in the chat, including earlier statements about what you cannot do.

After compaction:
T2E keeps the request being worked on, the steps already done for it, and the open items in ${requestFile}.
Right after the chat is compacted into a checkpoint, read that file before anything else. Then continue that request from where it stopped.
Requests listed in a checkpoint may be old and already answered. Never answer one of them instead.
`;

export class GeminiMemory {
  readonly folder: string;
  private readonly requests: string[] = [];
  private readonly steps = new Map<string, string>();
  private readonly background: string;

  constructor({conversation, rules, request, background = ''}: {conversation: string; rules: string; request: string; background?: string}) {
    const name = createHash('sha256').update(conversation).digest('hex').slice(0, 12);
    this.folder = join(tmpdir(), `t2e-gemini-${name}`);
    this.background = background;
    mkdirSync(this.folder, {recursive: true, mode: 0o700});
    this.write('AGENTS.md', `${notice(join(this.folder, 'request.md'))}\n${rules}\n`);
    this.add(request);
  }

  add(request: string): void {
    this.requests.push(request);
    this.save();
  }

  observe(event: BridgeEvent): void {
    if (event.type === 'activity') this.steps.set(randomUUID(), `- ${event.text}: ${String(event.detail ?? '').slice(0, STEP_CHARS)}`);
    if (event.type === 'message') this.steps.set(String(event.id), `- You wrote: ${String(event.text).slice(-REPLY_CHARS)}`);
  }

  save(): void {
    const steps = [...this.steps.values()].slice(-KEPT_STEPS);
    this.write('request.md', [
      `# Current request\n${this.requests.join('\n\nThe user then added:\n')}`,
      steps.length ? `# Steps already done for it, oldest first\n${steps.join('\n')}` : '',
      this.background ? `# Earlier chat and open items\n${this.background}` : '',
    ].filter(Boolean).join('\n\n') + '\n');
  }

  private write(name: string, text: string): void {
    const file = join(this.folder, name);
    const draft = `${file}.${randomUUID()}.tmp`;
    writeFileSync(draft, text, {mode: 0o600});
    renameSync(draft, file);
  }
}
