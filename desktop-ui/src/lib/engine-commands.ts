export type EngineCommand = {
  name: string;
  description: string;
  insert: string;
  enabled: boolean;
  kind?: string;
};
const compact = (s: string) => s.toLowerCase().replace(/[\s_:-]+/g, "");
function aliases(c: EngineCommand, all: EngineCommand[]) {
  const short = c.name.split(":").at(-1) ?? c.name;
  const names = [c.name];
  if (all.filter((x) => x.enabled && x.name.split(":").at(-1) === short).length === 1)
    names.push(short);
  return [...new Set(names.flatMap((n) => [n, n.replace(/-/g, " ")]))];
}
export function filterEngineCommands(text: string, all: EngineCommand[]) {
  const q = compact(text.trim().replace(/^[/\$]/, ""));
  return all.filter(
    (c) =>
      c.enabled &&
      (compact(c.name).includes(q) ||
        c.description.toLowerCase().includes(text.trim().slice(1).toLowerCase())),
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
