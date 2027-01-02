export type EngineCommand = {
  name: string;
  description: string;
  insert: string;
  enabled: boolean;
  kind?: string;
};
const compact = (s: string) => s.toLowerCase().replace(/[\s_:-]+/g, "");
const bareInsert = (insert: string) => insert.trim().replace(/^[/\$]/, "");
const indexes = new WeakMap<
  readonly EngineCommand[],
  { aliases: Map<string, EngineCommand>; longest: number }
>();
const shortName = (name: string) => name.split(":").at(-1) ?? name;
function aliasIndex(all: readonly EngineCommand[]) {
  const cached = indexes.get(all);
  if (cached) return cached;
  const counts = new Map<string, number>();
  for (const c of all) {
    if (!c.enabled) continue;
    const short = shortName(c.name);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  const aliases = new Map<string, EngineCommand>();
  let longest = 0;
  for (const c of all) {
    if (!c.enabled) continue;
    const short = shortName(c.name);
    const names = [c.name, bareInsert(c.insert)];
    if (counts.get(short) === 1) names.push(short);
    for (const name of names) {
      for (const alias of [name.toLowerCase(), name.toLowerCase().replace(/-/g, " ")])
        if (alias && !aliases.has(alias)) {
          aliases.set(alias, c);
          longest = Math.max(longest, alias.length);
        }
    }
  }
  const index = { aliases, longest };
  indexes.set(all, index);
  return index;
}
export function mergeEngineCommands(
  commands: EngineCommand[],
  skills: { name: string; enabled: boolean }[],
  runner: string,
): EngineCommand[] {
  const merged: EngineCommand[] = skills.map((s) => ({
    name: s.name,
    insert: (runner === "codex" ? "$" : "/") + s.name,
    enabled: s.enabled,
    description: s.name,
    kind: "skill",
  }));
  const seen = new Set(merged.map((c) => c.insert.trim().toLowerCase()));
  for (const c of commands) {
    const token = c.insert.trim().toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    merged.push({
      name: c.name,
      insert: c.insert,
      enabled: c.enabled,
      description: c.description || c.name,
      kind: c.kind || "command",
    });
  }
  return merged;
}
export function filterEngineCommands(text: string, all: EngineCommand[]) {
  const trimmed = text.trim();
  const q = compact(trimmed.replace(/^[/\$]/, ""));
  const raw = trimmed.slice(1).toLowerCase();
  return all.filter(
    (c) =>
      c.enabled &&
      (!trimmed.startsWith("$") || c.insert.trimStart().startsWith("$")) &&
      (compact(c.name).includes(q) ||
        compact(bareInsert(c.insert)).includes(q) ||
        c.description.toLowerCase().includes(raw)),
  );
}
export function resolveEngineCommand(text: string, all: EngineCommand[]) {
  const value = text.trim();
  if (!/^[/\$]/.test(value)) return null;
  const body = value.slice(1);
  const lower = body.toLowerCase();
  const { aliases, longest } = aliasIndex(all);
  let end = lower.length;
  if (end > longest) end = lower.lastIndexOf(" ", longest);
  while (end > 0) {
    const command = aliases.get(lower.slice(0, end));
    if (command) {
      const args = body.slice(end).trimStart();
      return { command, args, text: command.insert.trimEnd() + (args ? ` ${args}` : "") };
    }
    end = lower.lastIndexOf(" ", end - 1);
  }
  return null;
}
