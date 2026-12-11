export type EngineCommand = {
  name: string;
  description: string;
  insert: string;
  enabled: boolean;
  kind?: string;
};
const compact = (s: string) => s.toLowerCase().replace(/[\s_:-]+/g, "");
const bareInsert = (insert: string) => insert.trim().replace(/^[/\$]/, "");
function aliases(c: EngineCommand, all: EngineCommand[]) {
  const short = c.name.split(":").at(-1) ?? c.name;
  const full = bareInsert(c.insert);
  const names = [c.name, ...(full ? [full] : [])];
  if (all.filter((x) => x.enabled && x.name.split(":").at(-1) === short).length === 1)
    names.push(short);
  return [...new Set(names.flatMap((n) => [n, n.replace(/-/g, " ")]))];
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
  const found = all
    .filter((c) => c.enabled)
    .flatMap((c) => aliases(c, all).map((alias) => ({ command: c, alias })))
    .filter(
      ({ alias }) => lower === alias.toLowerCase() || lower.startsWith(`${alias.toLowerCase()} `),
    )
    .sort((a, b) => b.alias.length - a.alias.length)[0];
  if (!found) return null;
  const args = body.slice(found.alias.length).trimStart();
  return {
    command: found.command,
    args,
    text: found.command.insert.trimEnd() + (args ? ` ${args}` : ""),
  };
}
