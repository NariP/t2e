import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

const KEPT = 500;
export function rulesSent(dir: string) {
  const path = join(dir, 't2e-rules-sent.json');
  const read = (): Record<string, string> => {
    try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}; } catch { return {}; }
  };
  return {
    get: (conversation: string): string | undefined => read()[conversation],
    set(conversation: string, digest: string) {
      const {[conversation]: _, ...rest} = read();
      const rows = [...Object.entries(rest).slice(-(KEPT - 1)), [conversation, digest]];
      mkdirSync(dir, {recursive: true, mode: 0o700});
      const tmp = `${path}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(rows)), {mode: 0o600});
      renameSync(tmp, path);
    },
  };
}
